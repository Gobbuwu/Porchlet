-- Gate (issue #52, bug class 4): every column of a table in public or private that can hold text
-- people send (any type but numbers, dates, times, intervals, booleans, enums, network, geometric
-- and bit types, uuid and bytea, also inside domains, arrays, ranges or composites) has the one
-- text rule, private.valid_text (ADR 0039), or is on the reviewed allowlist
-- below with a reason. Checked over the whole catalog, so a column a later migration adds is
-- checked without being named. ADR 0045.
--
-- Scope: every such column in public and private, not only the ones authenticated writes
-- directly. A security definer function can write any table with text a member passed in, and
-- the catalog doesn't record which function writes which column, so the gate fails closed.
--
-- What counts as having the rule: the column's type is a string type (text, varchar, char, or a
-- domain over one; the rule can't see the strings inside json, xml, an array or a composite) and
-- a validated check constraint on a table (not a foreign table, where Postgres doesn't enforce
-- checks) names only this column and is exactly
--   check (private.valid_text(col, min, max, multiline))  or
--   check (col is null or private.valid_text(col, min, max, multiline))
-- with whole-number literals for min and max. Any other shape (the rule joined with OR, two
-- columns in one constraint, an array element, NOT VALID) fails the gate, which may over-report:
-- the fix is one plain constraint per column. Other check constraints on the column may sit
-- beside it, since every check must pass.
begin;
select plan(10);

-- The reviewed allowlist. Each entry is schema.table.column (as format('%I.%I.%I') writes it)
-- and says why the column doesn't take the text rule. Test 2 fails on an entry without a reason,
-- for a column that doesn't exist or isn't text, or for a column that has the rule now.
create temp table text_rule_allowlist (col text primary key, reason text);
-- >>> allowlist (filled with the gate below)
insert into text_rule_allowlist (col, reason) values
  ('public.files.kind',
   'one of a fixed list (deliverable, upload), held by its own check constraint; add_file sets it from the role'),
  ('public.files.object_path',
   'generated from three uuids (ADR 0036 decision 3); no one types it and it can''t be written'),
  ('public.files.state',
   'one of a fixed list (storing, stored, deleting), held by its own check constraint; only the file RPCs set it'),
  ('public.projects.status',
   'one of a fixed list (active, archived), held by its own check constraint'),
  ('public.workspace_members.role',
   'one of a fixed list (owner, client), held by its own check constraint'),
  ('private.rate_limit_hits.bucket',
   'no one types it: rate_limit_take builds it from a fixed scope name and the IP the server read; length checked (at most 200)');
-- Issue #63: added only when the column exists, so this file also passes on a main that doesn't
-- have the table yet (the tests merge before the code, ADR 0049).
insert into text_rule_allowlist (col, reason)
select 'public.approvals.decision',
       'one of a fixed list (approved, changes_requested), held by its own check constraint; only set_approval sets it'
 where to_regclass('public.approvals') is not null;
-- <<< allowlist

-- >>> gate
-- Each column of a table in public or private whose values can hold text: the types its values
-- pass through (its own type, each domain's base type, each array's element type, each range's
-- subtype, each composite type's attribute types) include one outside the non-text list in the
-- header. Containers (arrays, composites, ranges) and pseudo-types are judged by what they hold.
-- bytea counts as binary, not text. has_rule: a string column with one plain rule constraint, as
-- the header describes.
create temp view text_columns (relid, attnum, col, has_rule) as
with recursive
cols as (
  select a.attrelid as relid, a.attnum, c.relkind, a.attname, ty.typcategory,
         format('%I.%I.%I', n.nspname, c.relname, a.attname) as col
    from pg_attribute a join pg_class c on c.oid = a.attrelid join pg_namespace n on n.oid = c.relnamespace
         join pg_type ty on ty.oid = a.atttypid
   where n.nspname in ('public', 'private') and c.relkind in ('r', 'p', 'f')
     and a.attnum > 0 and not a.attisdropped),
col_types (relid, attnum, typid) as (
  select a.attrelid, a.attnum, a.atttypid
    from pg_attribute a join cols c on c.relid = a.attrelid and c.attnum = a.attnum
  union
  select ct.relid, ct.attnum, nxt.typid
    from col_types ct join pg_type ty on ty.oid = ct.typid
         cross join lateral (
           select ty.typbasetype where ty.typtype = 'd'
           union all select ty.typelem where ty.typcategory = 'A' and ty.typelem <> 0
           union all select r.rngsubtype from pg_range r where ty.oid in (r.rngtypid, r.rngmultitypid)
           union all select ca.atttypid from pg_attribute ca
                      where ty.typtype = 'c' and ca.attrelid = ty.typrelid and ca.attnum > 0
                        and not ca.attisdropped) nxt (typid))
select c.relid, c.attnum, c.col,
       c.relkind in ('r', 'p') and c.typcategory = 'S' and exists (
         select 1
           from pg_constraint con
                cross join lateral (
                  select regexp_replace(quote_ident(c.attname), '([][(){}.*+?^$|\\])', '\\\1', 'g') as q) i
                cross join lateral (select format('(%1$s|\(%1$s\)::text)', i.q) as v) x
          where con.conrelid = c.relid and con.contype = 'c' and con.convalidated
            and con.conkey = array[c.attnum]
            and exists (select 1 from pg_depend d
                         where d.classid = 'pg_constraint'::regclass and d.objid = con.oid
                           and d.refclassid = 'pg_proc'::regclass
                           and d.refobjid = 'private.valid_text(text,integer,integer,boolean)'::regprocedure)
            and (pg_get_constraintdef(con.oid)
                   ~ format('^CHECK \((private\.)?valid_text\(%s, \d+, \d+, (true|false)\)\)$', x.v)
                 or pg_get_constraintdef(con.oid)
                   ~ format('^CHECK \(\(\(%s IS NULL\) OR (private\.)?valid_text\(%s, \d+, \d+, (true|false)\)\)\)$',
                            i.q, x.v)))
  from cols c
 where exists (select 1 from col_types ct join pg_type ty on ty.oid = ct.typid
                where ct.relid = c.relid and ct.attnum = c.attnum
                  and ty.typcategory not in ('A', 'C', 'R', 'P', 'N', 'D', 'T', 'B', 'E', 'I', 'G', 'V')
                  and ty.oid not in ('uuid'::regtype, 'bytea'::regtype));

create temp view text_column_gaps (col, problem) as
select col, 'text column without the text rule and not on the allowlist'
  from text_columns
 where not has_rule and col not in (select col from text_rule_allowlist);

create temp view text_allowlist_gaps (col, problem) as
select col, 'no reason given' from text_rule_allowlist where coalesce(btrim(reason), '') = ''
union all
select a.col, 'not a text column of a table in public or private'
  from text_rule_allowlist a where a.col not in (select col from text_columns)
union all
select a.col, 'has the text rule, so the entry is stale'
  from text_rule_allowlist a join text_columns t on t.col = a.col where t.has_rule;
-- <<< gate

-- 1-2. The database as the migrations leave it.
select is_empty($$ select col || ': ' || problem from text_column_gaps $$,
  'every text column in public and private has the text rule or a reviewed allowlist entry');
select is_empty($$ select col || ': ' || problem from text_allowlist_gaps $$,
  'every allowlist entry has a reason and names a text column that lacks the rule');

-- 3-5. Planted mistakes (rolled back): the gate lists exactly the columns without the rule.
create domain public.zz_text_dom as text;
create domain public.zz_json_dom as jsonb;
create domain public.zz_text_list as text[];
create type public.zz_text_pair as (label text, n integer);
create type public.zz_text_mood as enum ('happy', 'sad');
create type public.zz_text_range as range (subtype = text);
create function public.valid_text(p text, p_min integer, p_max integer, p_multiline boolean)
returns boolean language sql immutable set search_path = '' as 'select true';
create table public.zz_text_probe (
  ok_plain text not null check (private.valid_text(ok_plain, 1, 80, false)),
  ok_nullable varchar(20) check (ok_nullable is null or private.valid_text(ok_nullable, 0, 20, true)),
  "ok ""Quoted""" text check (private.valid_text("ok ""Quoted""", 1, 5, false)),
  ok_domain public.zz_text_dom check (private.valid_text(ok_domain, 1, 5, false)),
  "ok.(v1)+" text check (private.valid_text("ok.(v1)+", 1, 5, false)),
  no_check text,
  no_check_varchar varchar(10),
  no_check_char char(3),
  no_check_json jsonb,
  no_check_domain public.zz_text_dom,
  no_check_json_domain public.zz_json_dom,
  no_check_composite public.zz_text_pair,
  no_check_range public.zz_text_range,
  no_check_xml xml,
  json_as_text jsonb check (private.valid_text(json_as_text::text, 2, 200, false)),
  array_as_text text[] check (private.valid_text(array_as_text::text, 2, 200, false)),
  not_text_uuid uuid,
  not_text_number numeric,
  not_text_time timestamptz,
  not_text_enum public.zz_text_mood,
  not_text_int_array integer[],
  no_check_list_domain public.zz_text_list,
  suffixed text check (private.valid_text(suffixed || 'x', 1, 5, false)),
  array_element text[] check (private.valid_text(array_element[1], 1, 5, false)),
  length_only text check (char_length(length_only) <= 80),
  rule_on_other_column text check (private.valid_text(ok_plain, 1, 5, false)),
  rule_or_empty text check (private.valid_text(rule_or_empty, 1, 5, false) or rule_or_empty = ''),
  pair_a text,
  pair_b text,
  not_valid text,
  lookalike text check (public.valid_text(lookalike, 1, 5, false)),
  computed_max text check (private.valid_text(computed_max, 1, char_length(computed_max), false)),
  nullable_computed_max text
    check (nullable_computed_max is null or private.valid_text(nullable_computed_max, 0, 5, nullable_computed_max = '')),
  check (private.valid_text(pair_a, 1, 5, false) and private.valid_text(pair_b, 1, 5, false))
);
alter table public.zz_text_probe add check (private.valid_text(not_valid, 1, 5, false)) not valid;

select results_eq(
  $$ select col collate "default" from text_column_gaps where col like 'public.zz_text_probe.%' order by 1 $$,
  $$ values ('public.zz_text_probe.array_as_text'), ('public.zz_text_probe.array_element'),
            ('public.zz_text_probe.computed_max'), ('public.zz_text_probe.json_as_text'),
            ('public.zz_text_probe.length_only'), ('public.zz_text_probe.lookalike'),
            ('public.zz_text_probe.no_check'), ('public.zz_text_probe.no_check_char'),
            ('public.zz_text_probe.no_check_composite'), ('public.zz_text_probe.no_check_domain'),
            ('public.zz_text_probe.no_check_json'), ('public.zz_text_probe.no_check_json_domain'),
            ('public.zz_text_probe.no_check_list_domain'), ('public.zz_text_probe.no_check_range'),
            ('public.zz_text_probe.no_check_varchar'), ('public.zz_text_probe.no_check_xml'),
            ('public.zz_text_probe.not_valid'), ('public.zz_text_probe.nullable_computed_max'),
            ('public.zz_text_probe.pair_a'), ('public.zz_text_probe.pair_b'),
            ('public.zz_text_probe.rule_on_other_column'), ('public.zz_text_probe.rule_or_empty'),
            ('public.zz_text_probe.suffixed') $$,
  'a planted public table: every text column without one plain rule constraint is listed; the five with it, and columns that hold no text, are not');

create table private.zz_text_probe (note text);
create extension if not exists postgres_fdw with schema extensions;
create server zz_text_server foreign data wrapper postgres_fdw;
create foreign table public.zz_text_foreign (note text check (private.valid_text(note, 1, 5, false)))
  server zz_text_server;
select results_eq(
  $$ select col collate "default" from text_column_gaps
      where col in ('private.zz_text_probe.note', 'public.zz_text_foreign.note') order by 1 $$,
  $$ values ('private.zz_text_probe.note'), ('public.zz_text_foreign.note') $$,
  'a text column in private, and one of a foreign table (whose checks Postgres does not enforce), are listed');

insert into text_rule_allowlist (col, reason) values
  ('public.zz_text_probe.ok_plain', 'planted: has the rule'),
  ('public.zz_text_probe.gone', 'planted: no such column'),
  ('public.zz_text_probe.no_check', ' '),
  ('public.workspaces.id', 'planted: not a text column');
select results_eq(
  $$ select (col || ': ' || problem) collate "default" from text_allowlist_gaps
      where col like 'public.zz_text_probe.%' or col = 'public.workspaces.id' order by 1 $$,
  $$ values ('public.workspaces.id: not a text column of a table in public or private'),
            ('public.zz_text_probe.gone: not a text column of a table in public or private'),
            ('public.zz_text_probe.no_check: no reason given'),
            ('public.zz_text_probe.ok_plain: has the text rule, so the entry is stale') $$,
  'planted allowlist entries: stale, missing, reason-less and non-text entries are listed');

-- 6. The gate accepts a table with only accepted shapes. 7-10. Those shapes accept good text and
-- refuse bad text: U+200B (zero width space) at either end, and text below the minimum. The table
-- has no other checks, so they don't interfere.
create table public.zz_text_shapes (
  plain text not null check (private.valid_text(plain, 1, 80, false)),
  nullable varchar(20) check (nullable is null or private.valid_text(nullable, 0, 20, true)),
  "Quoted ""Name""" text check (private.valid_text("Quoted ""Name""", 1, 5, false))
);
select is_empty($$ select col from text_column_gaps where col like 'public.zz_text_shapes.%' $$,
  'the gate lists no column of a table with only accepted shapes');
select lives_ok($$ insert into public.zz_text_shapes (plain, nullable, "Quoted ""Name""")
                   values ('report.pdf', null, 'ab') $$,
  'the plain shape accepts good text and the nullable shape accepts null');
select throws_ok(format($$ insert into public.zz_text_shapes (plain, "Quoted ""Name""") values (%L, 'ab') $$,
                        'report.pdf' || chr(8203)),
  '23514', 'new row for relation "zz_text_shapes" violates check constraint "zz_text_shapes_plain_check"',
  'the plain shape refuses text ending in an invisible character');
select throws_ok(format($$ insert into public.zz_text_shapes (plain, nullable, "Quoted ""Name""") values ('a', %L, 'ab') $$,
                        chr(8203) || 'b'),
  '23514', 'new row for relation "zz_text_shapes" violates check constraint "zz_text_shapes_nullable_check"',
  'the nullable shape refuses text starting with an invisible character');
select throws_ok($$ insert into public.zz_text_shapes (plain, "Quoted ""Name""") values ('a', '') $$,
  '23514', 'new row for relation "zz_text_shapes" violates check constraint "zz_text_shapes_Quoted "Name"_check"',
  'a quoted column name with the rule refuses empty text below its minimum');

select * from finish();
rollback;
