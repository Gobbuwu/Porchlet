-- Gate (issue #52, bug class 4): every column of a table in public or private that can hold text
-- people send (text, varchar, char, citext, json, and arrays, domains, ranges or composites of
-- them) has the one text rule, private.valid_text (ADR 0039), or is on the reviewed allowlist
-- below with a reason. Checked over the whole catalog, so a column a later migration adds is
-- checked without being named. ADR 0045.
--
-- Scope: every such column in public and private, not only the ones authenticated writes
-- directly. A security definer function can write any table with text a member passed in, and
-- the catalog doesn't record which function writes which column, so the gate fails closed.
--
-- What counts as having the rule: a validated check constraint on a table (not a foreign table,
-- where Postgres doesn't enforce checks) that names only this column and is exactly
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
-- <<< allowlist

-- >>> gate
create temp view text_columns (relid, attnum, col, has_rule) as
select null::oid, null::smallint, null::text, null::boolean where false;
create temp view text_column_gaps (col, problem) as
select null::text, null::text where false;
create temp view text_allowlist_gaps (col, problem) as
select null::text, null::text where false;
-- <<< gate

-- 1-2. The database as the migrations leave it.
select is_empty($$ select col || ': ' || problem from text_column_gaps $$,
  'every text column in public and private has the text rule or a reviewed allowlist entry');
select is_empty($$ select col || ': ' || problem from text_allowlist_gaps $$,
  'every allowlist entry has a reason and names a text column that lacks the rule');

-- 3-5. Planted mistakes (rolled back): the gate lists exactly the columns without the rule.
create domain public.zz_text_dom as text;
create type public.zz_text_pair as (label text, n integer);
create function public.valid_text(p text, p_min integer, p_max integer, p_multiline boolean)
returns boolean language sql immutable set search_path = '' as 'select true';
create table public.zz_text_probe (
  ok_plain text not null check (private.valid_text(ok_plain, 1, 80, false)),
  ok_nullable varchar(20) check (ok_nullable is null or private.valid_text(ok_nullable, 0, 20, true)),
  "ok ""Quoted""" text check (private.valid_text("ok ""Quoted""", 1, 5, false)),
  ok_domain public.zz_text_dom check (private.valid_text(ok_domain, 1, 5, false)),
  no_check text,
  no_check_varchar varchar(10),
  no_check_char char(3),
  no_check_json jsonb,
  no_check_domain public.zz_text_dom,
  no_check_composite public.zz_text_pair,
  array_element text[] check (private.valid_text(array_element[1], 1, 5, false)),
  length_only text check (char_length(length_only) <= 80),
  rule_on_other_column text check (private.valid_text(ok_plain, 1, 5, false)),
  rule_or_empty text check (private.valid_text(rule_or_empty, 1, 5, false) or rule_or_empty = ''),
  pair_a text,
  pair_b text,
  not_valid text,
  lookalike text check (public.valid_text(lookalike, 1, 5, false)),
  check (private.valid_text(pair_a, 1, 5, false) and private.valid_text(pair_b, 1, 5, false))
);
alter table public.zz_text_probe add check (private.valid_text(not_valid, 1, 5, false)) not valid;

select results_eq(
  $$ select col collate "default" from text_column_gaps where col like 'public.zz_text_probe.%' order by 1 $$,
  $$ values ('public.zz_text_probe.array_element'), ('public.zz_text_probe.length_only'),
            ('public.zz_text_probe.lookalike'), ('public.zz_text_probe.no_check'),
            ('public.zz_text_probe.no_check_char'), ('public.zz_text_probe.no_check_composite'),
            ('public.zz_text_probe.no_check_domain'), ('public.zz_text_probe.no_check_json'),
            ('public.zz_text_probe.no_check_varchar'), ('public.zz_text_probe.not_valid'),
            ('public.zz_text_probe.pair_a'), ('public.zz_text_probe.pair_b'),
            ('public.zz_text_probe.rule_on_other_column'), ('public.zz_text_probe.rule_or_empty') $$,
  'a planted public table: every text column without one plain rule constraint is listed, and the four with it are not');

create table private.zz_text_probe (note text);
create extension postgres_fdw schema extensions;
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

-- 6-10. The shapes the gate accepts do refuse bad text: U+200B (zero width space) at either end,
-- and text below the minimum. A table with only accepted shapes, so other checks don't interfere.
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
