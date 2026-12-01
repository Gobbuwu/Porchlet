-- Baseline checks that every later migration must keep passing.
-- Covers: private.instance, private.rate_limit_hits, private.rate_limit_key
begin;
select plan(49);

-- 1-3. Nothing in the API schemas is open by default.
-- private is included as defence in depth (migration 20261124000000_private_rls.sql).
select is_empty(
  $$ select c.oid::regclass::text
       from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname in ('public', 'graphql_public', 'private') and c.relkind in ('r', 'p')
        and not c.relrowsecurity $$,
  'every table in public, graphql_public and private has row level security on');

select is_empty(
  $$ select c.oid::regclass::text || ' to ' || r.rolname
       from pg_class c join pg_namespace n on n.oid = c.relnamespace
            cross join (values ('anon')) r (rolname)
      where n.nspname = 'public' and c.relkind in ('r', 'p', 'v', 'm', 'f')
        and has_table_privilege(r.rolname, c.oid, 'select,insert,update,delete,truncate,references,trigger') $$,
  'anon has no privileges on any table or view in public');

select results_eq(
  $$ select p.oid::regprocedure::text
       from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and has_function_privilege('anon', p.oid, 'execute') order by 1 $$,
  $$ values ('rate_limit_release(text,bigint[])'), ('rate_limit_take(text,text,text[],integer[],integer[])') $$,
  'anon can execute only rate_limit_take() and rate_limit_release() in public (setup_status() is added in M5)');

-- 4-6. The private schema is closed to anon; authenticated reaches only the policy helpers.
select ok(not has_schema_privilege('anon', 'private', 'usage'), 'anon has no usage on schema private');
-- M2 grants authenticated usage on private for the policy helpers, and execute on them only.
select results_eq(
  $$ select p.oid::regprocedure::text
       from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'private' and has_function_privilege('authenticated', p.oid, 'execute') order by 1 $$,
  $$ values ('private.co_member_ids()'), ('private.member_workspace_ids()'), ('private.owner_workspace_ids()') $$,
  'authenticated can execute only the three policy helpers in private');
-- With usage on private, a grant on a private table or sequence would take effect, so none may exist.
select is_empty(
  $$ select c.oid::regclass::text || ' to ' || r.rolname
       from pg_class c join pg_namespace n on n.oid = c.relnamespace
            cross join (values ('anon'), ('authenticated')) r (rolname)
      where n.nspname = 'private'
        and ((c.relkind in ('r', 'p', 'v', 'm', 'f')
              and has_table_privilege(r.rolname, c.oid, 'select,insert,update,delete,truncate,references,trigger'))
          or (c.relkind = 'S' and has_sequence_privilege(r.rolname, c.oid, 'usage,select,update'))) $$,
  'anon and authenticated have no privileges on any table, view or sequence in private');

-- 7-9. Catalog gates (issue #50, bug class 5): checked over the whole catalog, not per-file lists,
-- so a function or table a later migration adds is checked without being named. The planted
-- cases at the end of this file show each gate reports what it is meant to catch.
--
-- Gate A: every function in public and private is security definer with search_path = '', or
-- is on this allowlist of reviewed security invoker functions (which still need
-- search_path = ''). Each entry names the function as schema.name(argument types) and says why it
-- must run as the caller. Functions that belong to an extension are left out.
create temp table invoker_allowlist (signature text primary key, reason text);
-- (no entries: every function on main is security definer)

create temp view definer_gaps (fn, problem) as
with fns as (
  select p.oid, p.prosecdef, p.proconfig,
         format('%I.%I(%s)', n.nspname, p.proname, pg_get_function_identity_arguments(p.oid)) as fn
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname in ('public', 'private')
     and not exists (select 1 from pg_depend d
                      where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e'))
select fn, 'security invoker and not on the allowlist'
  from fns where not prosecdef and fn not in (select signature from invoker_allowlist)
union all
select fn, case when exists (select 1 from unnest(proconfig) s where s like 'search_path=%')
                then 'search_path is not empty' else 'search_path is not set' end
  from fns where not ('search_path=""' = any (coalesce(proconfig, '{}')));

create temp view allowlist_gaps (signature, problem) as
select signature, 'no security invoker function in public or private has this signature'
  from invoker_allowlist a
 where not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                    where n.nspname in ('public', 'private') and not p.prosecdef
                      and format('%I.%I(%s)', n.nspname, p.proname,
                                 pg_get_function_identity_arguments(p.oid)) = a.signature)
union all
select signature, 'no reason given' from invoker_allowlist where coalesce(btrim(reason), '') = '';

-- Gate B: Postgres runs some expressions on a table with the privileges of the role writing it,
-- so that role needs execute on every function (and operator function) they call, and usage on
-- every sequence a default takes values from. Measured on Postgres 17 (M3.md, issue #50): check
-- constraints, column defaults, generated columns, index expressions, domain checks and policies
-- check the writer's execute grant; a trigger's own function does not. Policies are skipped for
-- roles with BYPASSRLS and for the table owner unless the table forces RLS, and only a table's own
-- policies apply to writes on it (a parent's policies, not its partitions', guard writes through it).
-- Each row is one table, one expression, one object it uses and one role that can write the table
-- (or that the policy applies to) but cannot use that object.
create temp view writer_gaps (tbl, expr, obj, role) as
with recursive
roles as (select oid, rolname, rolbypassrls from pg_roles where not rolsuper and rolname !~ '^pg_'),
tables as (
  select c.oid, c.relowner, c.relforcerowsecurity, format('%I.%I', n.nspname, c.relname) as tbl
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname in ('public', 'private') and c.relkind in ('r', 'p')),
-- A table and its partition or inheritance parents: a write through a parent runs the child's
-- expressions with the writer's grants, though the writer holds none on the child.
ancestors (relid, anc) as (
  select oid, oid from tables
  union
  select a.relid, i.inhparent from ancestors a join pg_inherits i on i.inhrelid = a.anc),
-- The types a column's values pass through: its own type, then each domain's base type, each
-- array's element type, each range's subtype and each composite type's attribute types.
col_types (relid, col, typid) as (
  select a.attrelid, a.attname, a.atttypid
    from pg_attribute a join tables t on t.oid = a.attrelid
   where a.attnum > 0 and not a.attisdropped
  union
  select ct.relid, ct.col, nxt.typid
    from col_types ct join pg_type ty on ty.oid = ct.typid
         cross join lateral (
           select ty.typbasetype where ty.typtype = 'd'
           union all select ty.typelem where ty.typcategory = 'A' and ty.typelem <> 0
           union all select r.rngsubtype from pg_range r where ty.oid in (r.rngtypid, r.rngmultitypid)
           union all select ca.atttypid from pg_attribute ca
                      where ty.typtype = 'c' and ca.attrelid = ty.typrelid and ca.attnum > 0
                        and not ca.attisdropped) nxt (typid)),
-- Each expression that runs as the writer, with the table it guards. skip_fn is the trigger's own
-- function, which runs without an execute check (only its WHEN clause is checked).
exprs (relid, expr, classid, objid, skip_fn) as (
  select c.conrelid, format('check constraint %I', c.conname), 'pg_constraint'::regclass, c.oid, 0::oid
    from pg_constraint c where c.contype = 'c' and c.conrelid in (select oid from tables)
  union all
  select d.adrelid,
         format('%s of column %I', case when a.attgenerated <> '' then 'generated expression' else 'default' end,
                a.attname),
         'pg_attrdef'::regclass, d.oid, 0::oid
    from pg_attrdef d join pg_attribute a on a.attrelid = d.adrelid and a.attnum = d.adnum
   where d.adrelid in (select oid from tables)
  union all
  select i.indrelid, format('index %I', ic.relname), 'pg_class'::regclass, i.indexrelid, 0::oid
    from pg_index i join pg_class ic on ic.oid = i.indexrelid where i.indrelid in (select oid from tables)
  union all
  select tg.tgrelid, format('WHEN clause of trigger %I', tg.tgname), 'pg_trigger'::regclass, tg.oid, tg.tgfoid
    from pg_trigger tg where not tg.tgisinternal and tg.tgrelid in (select oid from tables)
  union all
  select ct.relid, format('check constraint %I of domain %s on column %I', dc.conname, dc.contypid::regtype, ct.col),
         'pg_constraint'::regclass, dc.oid, 0::oid
    from col_types ct join pg_constraint dc on dc.contypid = ct.typid and dc.contype = 'c'
  union all
  select ct.relid, format('default of domain %s on column %I', ct.typid::regtype, ct.col), 'pg_type'::regclass,
         ct.typid, 0::oid
    from col_types ct join pg_type ty on ty.oid = ct.typid where ty.typtype = 'd' and ty.typdefaultbin is not null
  union all
  select pl.polrelid, format('policy %I', pl.polname), 'pg_policy'::regclass, pl.oid, 0::oid
    from pg_policy pl where pl.polrelid in (select oid from tables)),
-- What each expression uses: functions, the functions behind operators, and sequences.
uses (relid, expr, classid, objid, fn, seq) as (
  select e.relid, e.expr, e.classid, e.objid, d.refobjid, null::oid
    from exprs e join pg_depend d on d.classid = e.classid and d.objid = e.objid
   where d.refclassid = 'pg_proc'::regclass and d.refobjid <> e.skip_fn
  union all
  select e.relid, e.expr, e.classid, e.objid, o.oprcode::oid, null::oid
    from exprs e join pg_depend d on d.classid = e.classid and d.objid = e.objid
         join pg_operator o on d.refclassid = 'pg_operator'::regclass and o.oid = d.refobjid
  union all
  select e.relid, e.expr, e.classid, e.objid, null::oid, d.refobjid
    from exprs e join pg_depend d on d.classid = e.classid and d.objid = e.objid
         join pg_class s on d.refclassid = 'pg_class'::regclass and s.oid = d.refobjid and s.relkind = 'S')
select t.tbl, u.expr,
       case when u.fn is not null then format('function %s', u.fn::regprocedure)
            else format('sequence %s', u.seq::regclass) end, r.rolname
  from uses u join tables t on t.oid = u.relid
       left join pg_policy pl on u.classid = 'pg_policy'::regclass and pl.oid = u.objid
       cross join roles r
 where case when u.fn is not null then not has_function_privilege(r.oid, u.fn, 'execute')
            else not has_sequence_privilege(r.oid, u.seq, 'usage,update') end
   and case
         when pl.oid is null then exists (select 1 from ancestors an where an.relid = u.relid
                                            and has_any_column_privilege(r.oid, an.anc, 'insert,update'))
         else not r.rolbypassrls
              and (r.oid <> t.relowner or t.relforcerowsecurity)
              and (0::oid = any (pl.polroles)
                   or exists (select 1 from unnest(pl.polroles) pr where pg_has_role(r.oid, pr, 'member')))
              and case pl.polcmd
                    when 'a' then has_any_column_privilege(r.oid, u.relid, 'insert')
                    when 'w' then has_any_column_privilege(r.oid, u.relid, 'update')
                    when 'd' then has_table_privilege(r.oid, u.relid, 'delete')
                    -- select policies also apply to UPDATE, DELETE and INSERT ... RETURNING
                    else has_any_column_privilege(r.oid, u.relid, 'select,insert,update')
                         or has_table_privilege(r.oid, u.relid, 'delete') end
       end;

select is_empty($$ select fn || ': ' || problem from definer_gaps $$,
  'every function in public and private is security definer with search_path = '''' (or on the invoker allowlist)');
select is_empty($$ select signature || ': ' || problem from allowlist_gaps $$,
  'every invoker allowlist entry names an invoker function in public or private and gives a reason');
select is_empty($$ select format('%s: %s uses %s, but %s can write it and cannot use that', tbl, expr, obj, role)
                     from writer_gaps $$,
  'every function or sequence a write-time expression or policy uses is usable by every role that writes the table');

-- 10-15. private.instance: one row, no second row, no API access.
select has_table('private', 'instance', 'private.instance exists');
select is((select count(*)::int from private.instance), 1, 'private.instance has exactly one row');
select throws_ok($$ insert into private.instance default values $$, '23505', null,
  'a second private.instance row is rejected (primary key)');
select throws_ok($$ insert into private.instance (id) values (false) $$, '23514', null,
  'private.instance id must be true (check constraint)');
select ok(not has_table_privilege('anon', 'private.instance', 'select,insert,update,delete'),
  'anon has no privileges on private.instance');
select ok(not has_table_privilege('authenticated', 'private.instance', 'select,insert,update,delete'),
  'authenticated has no privileges on private.instance');

-- 16-20. Objects that later migrations create in public get no API grants by default.
-- The probes are rolled back with the transaction.
create table public.zz_default_privs_probe (id uuid primary key default gen_random_uuid());
create function public.zz_default_privs_probe_fn() returns int language sql as 'select 1';

select ok(not has_table_privilege('anon', 'public.zz_default_privs_probe',
  'select,insert,update,delete,truncate,references,trigger'), 'a new public table gets no anon grants');
select ok(not has_table_privilege('authenticated', 'public.zz_default_privs_probe',
  'select,insert,update,delete,truncate,references,trigger'), 'a new public table gets no authenticated grants');
select ok(not has_function_privilege('anon', 'public.zz_default_privs_probe_fn()', 'execute'),
  'a new public function is not executable by anon');
select ok(not has_function_privilege('authenticated', 'public.zz_default_privs_probe_fn()', 'execute'),
  'a new public function is not executable by authenticated');
select is(current_user::text, 'postgres',
  'tests run as postgres, the role whose default privileges the migration changes');

-- 21. pgTAP still works after switching to an API role (M2's policy tests rely on this).
set local role authenticated;
select ok(true, 'pgTAP functions run as authenticated');
reset role;

-- 22-29. RLS on private tables, with no policies, is a lock behind the missing grants.
-- No policy may exist: a policy here would open rows to whoever a later grant reaches.
select is_empty(
  $$ select schemaname || '.' || tablename || ' ' || policyname from pg_policies where schemaname = 'private' $$,
  'no table in private has a policy');

-- The security definer functions run as postgres. They keep working because postgres owns the
-- tables and has BYPASSRLS, and no private table forces RLS on its owner.
select ok((select rolbypassrls from pg_roles where rolname = 'postgres'), 'postgres has BYPASSRLS');
select is_empty(
  $$ select c.oid::regclass::text || ' owned by ' || pg_get_userbyid(c.relowner)
       from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'private' and c.relkind in ('r', 'p')
        and (pg_get_userbyid(c.relowner) <> 'postgres' or c.relforcerowsecurity) $$,
  'every private table is owned by postgres and does not force RLS');

-- Simulate the mistake RLS guards against: grant authenticated the schema and the tables (rolled
-- back with the transaction), then check it still sees and writes nothing. Each table gets a row
-- first so that "sees nothing" means RLS hid it.
insert into private.rate_limit_hits (bucket) values ('baseline|probe');
delete from private.rate_limit_key;
insert into private.rate_limit_key (key_hash) values (extensions.digest('baseline-probe', 'sha256'));
grant usage on schema private to authenticated;
grant select, insert, update, delete on private.instance, private.rate_limit_hits, private.rate_limit_key
  to authenticated;

set local role authenticated;
select is((select count(*)::int from private.instance), 0,
  'with a mistaken grant, authenticated still reads no private.instance row');
select is((select count(*)::int from private.rate_limit_hits), 0,
  'with a mistaken grant, authenticated still reads no private.rate_limit_hits row');
select is((select count(*)::int from private.rate_limit_key), 0,
  'with a mistaken grant, authenticated still reads no private.rate_limit_key row');
select throws_ok($$ insert into private.rate_limit_hits (bucket) values ('forged') $$, '42501', null,
  'with a mistaken grant, authenticated still cannot insert into private.rate_limit_hits');
select is_empty($$ update private.instance set setup_completed_at = now() returning id $$,
  'with a mistaken grant, authenticated still cannot update private.instance');
reset role;

-- 30-49. The gates catch planted mistakes (rolled back with the transaction). Each planted write
-- also runs as the role the gate names, to show the gap is real: the write fails with
-- "permission denied" for the function or sequence, or succeeds where the gate reports nothing.
-- Gate A plants: an invoker function, a non-empty search_path, no search_path, an allowlisted
-- invoker function (passes), and three bad allowlist entries.
create function public.zz_gate_invoker() returns int language sql set search_path = '' as 'select 1';
create function private.zz_gate_path() returns int language sql security definer set search_path = public
  as 'select 1';
create function private.zz_gate_nopath() returns int language sql security definer as 'select 1';
create function public.zz_gate_allowed() returns int language sql set search_path = '' as 'select 1';
insert into invoker_allowlist (signature, reason) values
  ('public.zz_gate_allowed()', 'planted: an allowlisted invoker function passes'),
  ('public.zz_gate_gone()', 'planted: names no function'),
  ('private.zz_gate_path()', 'planted: names a security definer function'),
  ('public.zz_gate_invoker()', ' ');

select set_eq($$ select fn, problem from definer_gaps where fn like '%zz\_gate%' $$,
  $$ values ('private.zz_gate_path()', 'search_path is not empty'),
            ('private.zz_gate_nopath()', 'search_path is not set') $$,
  'gate A reports a definer function with a non-empty or unset search_path, and passes allowlisted invokers');
select set_eq($$ select signature, problem from allowlist_gaps where signature like '%zz\_gate%' $$,
  $$ values ('public.zz_gate_gone()', 'no security invoker function in public or private has this signature'),
            ('private.zz_gate_path()', 'no security invoker function in public or private has this signature'),
            ('public.zz_gate_invoker()', 'no reason given') $$,
  'gate A reports allowlist entries for missing or definer functions, and entries with no reason');
delete from invoker_allowlist where signature = 'public.zz_gate_invoker()';
select set_eq($$ select fn, problem from definer_gaps where fn = 'public.zz_gate_invoker()' $$,
  $$ values ('public.zz_gate_invoker()', 'security invoker and not on the allowlist') $$,
  'gate A reports an invoker function that is not on the allowlist');

-- Gate B plants: private functions that service_role and authenticated cannot execute (private
-- has no default grants, the trap behind bug class 5), one they can, and one table per kind of
-- expression, writable by service_role.
create function private.zz_gate_bool(int) returns boolean language sql immutable security definer
  set search_path = '' as 'select true';
create function private.zz_gate_int(int) returns int language sql immutable security definer
  set search_path = '' as 'select $1';
create function private.zz_gate_cmp(int, int) returns boolean language sql immutable security definer
  set search_path = '' as 'select true';
create function private.zz_gate_trg() returns trigger language plpgsql security definer
  set search_path = '' as 'begin return new; end';
create function private.zz_gate_ok(int) returns boolean language sql immutable security definer
  set search_path = '' as 'select true';
revoke all on function private.zz_gate_bool(int), private.zz_gate_int(int), private.zz_gate_cmp(int, int),
  private.zz_gate_trg(), private.zz_gate_ok(int) from public, anon, authenticated, service_role;
grant execute on function private.zz_gate_ok(int) to authenticated, service_role;
create operator public.<<< (function = private.zz_gate_cmp, leftarg = int, rightarg = int);
create sequence public.zz_gate_seq;
revoke all on sequence public.zz_gate_seq from public, anon, authenticated, service_role;
create domain public.zz_gate_d as int check (private.zz_gate_bool(value));
create domain public.zz_gate_d2 as public.zz_gate_d;
create type public.zz_gate_c as (x public.zz_gate_d);
create type public.zz_gate_r as range (subtype = public.zz_gate_d);

create table public.zz_gate_chk (a int check (private.zz_gate_bool(a)));
create table public.zz_gate_def (a int default private.zz_gate_int(1));
create table public.zz_gate_gen (a int, b int generated always as (private.zz_gate_int(a)) stored);
create table public.zz_gate_idx (a int);
create index zz_gate_idx_a on public.zz_gate_idx (private.zz_gate_int(a));
create table public.zz_gate_dom (a public.zz_gate_d2);
create table public.zz_gate_arr (a public.zz_gate_d[]);
create table public.zz_gate_comp (a public.zz_gate_c);
create table public.zz_gate_rng (a public.zz_gate_r);
create table public.zz_gate_op (a int check (a <<< 5));
create table public.zz_gate_seqt (a int default nextval('public.zz_gate_seq'));
create table public.zz_gate_when (a int);
create trigger zz_gate_when_t before insert on public.zz_gate_when for each row
  when (private.zz_gate_bool(new.a)) execute function private.zz_gate_trg();
create table public.zz_gate_trgfn (a int);
create trigger zz_gate_trgfn_t before insert on public.zz_gate_trgfn for each row
  execute function private.zz_gate_trg();
create table public.zz_gate_ok (a int check (private.zz_gate_ok(a)));
create table public.zz_gate_part (a int) partition by list (a);
create table public.zz_gate_part_1 partition of public.zz_gate_part (check (private.zz_gate_bool(a)))
  for values in (1);
revoke all on public.zz_gate_part_1 from public, anon, authenticated, service_role;
create table public.zz_gate_pol (a int);
alter table public.zz_gate_pol enable row level security;
create policy zz_gate_pol_ins on public.zz_gate_pol for insert to authenticated
  with check (private.zz_gate_bool(a));
revoke all on public.zz_gate_chk, public.zz_gate_def, public.zz_gate_gen, public.zz_gate_idx,
  public.zz_gate_dom, public.zz_gate_arr, public.zz_gate_op, public.zz_gate_seqt, public.zz_gate_when,
  public.zz_gate_trgfn, public.zz_gate_ok, public.zz_gate_pol, public.zz_gate_part, public.zz_gate_comp,
  public.zz_gate_rng from public, anon, authenticated, service_role;
grant insert on public.zz_gate_chk, public.zz_gate_def, public.zz_gate_gen, public.zz_gate_idx,
  public.zz_gate_dom, public.zz_gate_arr, public.zz_gate_op, public.zz_gate_seqt, public.zz_gate_when,
  public.zz_gate_trgfn, public.zz_gate_ok, public.zz_gate_pol, public.zz_gate_part, public.zz_gate_comp,
  public.zz_gate_rng to service_role;
grant insert on public.zz_gate_pol to authenticated;

select set_eq($$ select tbl, expr, obj, role from writer_gaps where tbl like 'public.zz\_gate%' $$,
  $$ values
    ('public.zz_gate_chk', 'check constraint zz_gate_chk_a_check', 'function private.zz_gate_bool(integer)', 'service_role'),
    ('public.zz_gate_def', 'default of column a', 'function private.zz_gate_int(integer)', 'service_role'),
    ('public.zz_gate_gen', 'generated expression of column b', 'function private.zz_gate_int(integer)', 'service_role'),
    ('public.zz_gate_idx', 'index zz_gate_idx_a', 'function private.zz_gate_int(integer)', 'service_role'),
    ('public.zz_gate_dom', 'check constraint zz_gate_d_check of domain zz_gate_d on column a',
       'function private.zz_gate_bool(integer)', 'service_role'),
    ('public.zz_gate_arr', 'check constraint zz_gate_d_check of domain zz_gate_d on column a',
       'function private.zz_gate_bool(integer)', 'service_role'),
    ('public.zz_gate_comp', 'check constraint zz_gate_d_check of domain zz_gate_d on column a',
       'function private.zz_gate_bool(integer)', 'service_role'),
    ('public.zz_gate_rng', 'check constraint zz_gate_d_check of domain zz_gate_d on column a',
       'function private.zz_gate_bool(integer)', 'service_role'),
    ('public.zz_gate_op', 'check constraint zz_gate_op_a_check', 'function private.zz_gate_cmp(integer,integer)',
       'service_role'),
    ('public.zz_gate_seqt', 'default of column a', 'sequence zz_gate_seq', 'service_role'),
    ('public.zz_gate_when', 'WHEN clause of trigger zz_gate_when_t', 'function private.zz_gate_bool(integer)',
       'service_role'),
    ('public.zz_gate_part_1', 'check constraint zz_gate_part_1_a_check', 'function private.zz_gate_bool(integer)',
       'service_role'),
    ('public.zz_gate_pol', 'policy zz_gate_pol_ins', 'function private.zz_gate_bool(integer)', 'authenticated') $$,
  'gate B reports each planted expression whose function or sequence a writer cannot use, and nothing else');

set local role service_role;
select throws_ok($$ insert into public.zz_gate_chk values (1) $$, '42501',
  'permission denied for function zz_gate_bool', 'a check constraint runs with the writer''s execute grant');
select throws_ok($$ insert into public.zz_gate_def default values $$, '42501',
  'permission denied for function zz_gate_int', 'a column default runs with the writer''s execute grant');
select throws_ok($$ insert into public.zz_gate_gen (a) values (1) $$, '42501',
  'permission denied for function zz_gate_int', 'a generated column runs with the writer''s execute grant');
select throws_ok($$ insert into public.zz_gate_idx values (1) $$, '42501',
  'permission denied for function zz_gate_int', 'an index expression runs with the writer''s execute grant');
select throws_ok($$ insert into public.zz_gate_dom values (1) $$, '42501',
  'permission denied for function zz_gate_bool', 'a domain check (domain over domain) runs with the writer''s grant');
select throws_ok($$ insert into public.zz_gate_arr values (array[1]) $$, '42501',
  'permission denied for function zz_gate_bool', 'a domain check on array elements runs with the writer''s grant');
select throws_ok($$ insert into public.zz_gate_comp values (row(1)) $$, '42501',
  'permission denied for function zz_gate_bool', 'a domain check inside a composite runs with the writer''s grant');
select throws_ok($$ insert into public.zz_gate_rng values (public.zz_gate_r(1, 2)) $$, '42501',
  'permission denied for function zz_gate_bool', 'a domain check on range bounds runs with the writer''s grant');
select throws_ok($$ insert into public.zz_gate_op values (1) $$, '42501',
  'permission denied for function zz_gate_cmp', 'an operator''s function runs with the writer''s execute grant');
select throws_ok($$ insert into public.zz_gate_seqt default values $$, '42501',
  'permission denied for sequence zz_gate_seq', 'a nextval default needs the writer''s usage on the sequence');
select throws_ok($$ insert into public.zz_gate_when values (1) $$, '42501',
  'permission denied for function zz_gate_bool', 'a trigger WHEN clause runs with the writer''s execute grant');
select throws_ok($$ insert into public.zz_gate_part values (1) $$, '42501',
  'permission denied for function zz_gate_bool', 'a partition''s check runs with the grant of a writer of its parent');
select lives_ok($$ insert into public.zz_gate_trgfn values (1) $$,
  'a trigger''s own function runs without the writer''s execute grant (so gate B skips it)');
select lives_ok($$ insert into public.zz_gate_ok values (1) $$,
  'a granted check constraint function lets the write through (gate B reports nothing for it)');
select lives_ok($$ insert into public.zz_gate_pol values (1) $$,
  'policies do not apply to service_role (BYPASSRLS), so gate B skips it');
reset role;
set local role authenticated;
select throws_ok($$ insert into public.zz_gate_pol values (1) $$, '42501',
  'permission denied for function zz_gate_bool', 'a policy runs with the writer''s execute grant');
reset role;

select * from finish();
rollback;
