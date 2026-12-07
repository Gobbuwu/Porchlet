-- Baseline checks that every later migration must keep passing.
-- Covers: private.instance, private.rate_limit_hits, private.rate_limit_key
begin;
select plan(87);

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
  -- setup_locked() comes with the M5 setup migration (#148); 200_setup pins that it exists.
  $$ select f from (values ('rate_limit_release(text,bigint[])'), ('rate_limit_take(text,text,text[],integer[],integer[])'), ('setup_locked()')) v(f)
      where f <> 'setup_locked()' or to_regprocedure('public.setup_locked()') is not null order by 1 $$,
  'anon can execute only rate_limit_take(), rate_limit_release() and setup_locked() (ADR 0056) in public');

-- 4-6. The private schema is closed to anon; authenticated reaches only the policy helpers and the text rule.
select ok(not has_schema_privilege('anon', 'private', 'usage'), 'anon has no usage on schema private');
-- M2 grants authenticated usage on private for the policy helpers, and execute on them only; the
-- text rule too, since the check constraints on the tables it writes run as the writer (ADR 0046).
select results_eq(
  $$ select p.oid::regprocedure::text
       from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'private' and has_function_privilege('authenticated', p.oid, 'execute')
        and p.proname not in ('aal2', 'mfa_ok') -- ADR 0050's two helpers, checked by 175_aal_catalog.test.sql
      order by 1 $$,
  $$ values ('private.co_member_ids()'), ('private.member_workspace_ids()'), ('private.owner_workspace_ids()'),
            ('private.valid_text(text,integer,integer,boolean)') $$,
  'authenticated can execute only the three policy helpers and the text rule in private');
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

-- 7-12. private.instance: one row, no second row, no API access.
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

-- 13-17. Objects that later migrations create in public get no API grants by default.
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

-- 18. pgTAP still works after switching to an API role (M2's policy tests rely on this).
set local role authenticated;
select ok(true, 'pgTAP functions run as authenticated');
reset role;

-- 19-26. RLS on private tables, with no policies, is a lock behind the missing grants.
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

-- 27-29. Catalog gates (issue #50, bug class 5): checked over the whole catalog, not per-file
-- lists, so a function or table a later migration adds is checked without being named. Tests 30
-- onwards plant mistakes and show each gate reports what it is meant to catch. The gates must see
-- only migration objects, so first undo the probes and the simulated grants above.
drop table public.zz_default_privs_probe;
drop function public.zz_default_privs_probe_fn();
revoke select, insert, update, delete on private.instance, private.rate_limit_hits, private.rate_limit_key
  from authenticated;

-- Gate A: every function in public and private is security definer with search_path = '', or is
-- on this allowlist of reviewed security invoker functions (which still need search_path = '').
-- Each entry names the function as schema.name(argument types) and says why it must run as the
-- caller. Left out: extension members, functions Postgres generates for a type (range and
-- multirange constructors), and aggregates, which can be neither security definer nor SET a
-- search_path (their support functions are checked like any other function).
create temp table invoker_allowlist (signature text primary key, reason text);
insert into invoker_allowlist (signature, reason) values
  ('private.valid_text(p text, p_min integer, p_max integer, p_multiline boolean)',
   'reads no data, so running as its owner would add rights and nothing else (ADR 0039)');

create temp view definer_gaps (fn, problem) as
with fns as (
  select p.oid, p.prosecdef, p.proconfig,
         format('%I.%I(%s)', n.nspname, p.proname, pg_get_function_identity_arguments(p.oid)) as fn
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname in ('public', 'private') and p.prokind <> 'a'
     and not exists (select 1 from pg_depend d
                      where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype in ('e', 'i')))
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
-- so that role needs execute on every function (and operator function) they call, usage on every
-- sequence they take values from, and, for a policy, select on every other table it reads.
-- Measured on PostgreSQL 17 (M3.md section 10, and tests 33 to 65): check constraints, column
-- defaults, generated columns, index expressions, trigger WHEN clauses, domain checks, domain
-- defaults, rule actions (functions only; a rule's table writes use the owner's grants) and
-- policies check the writer's grants; a trigger's own function does not. Which writes run which
-- expression:
--   * a write through a partition or inheritance parent runs the child's checks, generated
--     columns, indexes and triggers, but not its column defaults, rules or policies;
--   * a domain default runs only for a column whose own type is the domain (or a domain over
--     it, nearest default first) and that has no default of its own;
--   * a trigger's WHEN clause runs for the events the trigger fires on;
--   * a policy applies to the roles it names (or all) and roles that inherit them, except BYPASSRLS
--     roles and the table owner (and roles inheriting it) unless the table forces RLS, and only for
--     its command (select policies also guard UPDATE,
--     DELETE and INSERT ... RETURNING, so any privilege counts for them).
-- Views are checked like tables: a view's query and its column defaults run as the role using the
-- view, and a security_invoker view also reads its relations with that role's grants (tests 66
-- to 87). A view's query runs for SELECT, UPDATE and DELETE, and for INSERT only under a check
-- option; an INSERT is counted too when another view reads this one (a cascaded check option
-- there would run this query), which may over-report, failing closed (ADR 0043).
-- A write that reaches a table with another role's table privileges would run that table's
-- expressions as a writer this gate does not count: a view without security_invoker writes its
-- base table with the view owner's privileges, and a rule's actions with the rule owner's.
-- write_route_gaps (below) fails on both, so a writer of a table always holds a privilege on it
-- or on a parent (ADR 0043).
-- Each row is one table, one expression, one object it uses and one role that can make it run
-- but cannot use that object.
create temp view writer_gaps (tbl, expr, obj, role) as
with recursive
roles as (select oid, rolname, rolbypassrls from pg_roles where not rolsuper and rolname !~ '^pg_'),
tables as (
  select c.oid, c.relowner, c.relforcerowsecurity, format('%I.%I', n.nspname, c.relname) as tbl
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname in ('public', 'private') and c.relkind in ('r', 'p', 'v')),
-- A table and its partition or inheritance parents.
ancestors (relid, anc) as (
  select oid, oid from tables
  union
  select a.relid, i.inhparent from ancestors a join pg_inherits i on i.inhrelid = a.anc),
-- The types a column's values pass through: its own type, then each domain's base type, each
-- array's element type, each range's subtype and each composite type's attribute types. top: the
-- type is the column's own type or a domain base of it; shadowed: a domain nearer the column has
-- its own default.
col_types (relid, colnum, typid, top, shadowed) as (
  select a.attrelid, a.attnum, a.atttypid, true, false
    from pg_attribute a join tables t on t.oid = a.attrelid
   where a.attnum > 0 and not a.attisdropped
  union
  select ct.relid, ct.colnum, nxt.typid, ct.top and nxt.is_base,
         ct.shadowed or (ty.typtype = 'd' and ty.typdefaultbin is not null)
    from col_types ct join pg_type ty on ty.oid = ct.typid
         cross join lateral (
           select ty.typbasetype, true where ty.typtype = 'd'
           union all select ty.typelem, false where ty.typcategory = 'A' and ty.typelem <> 0
           union all select r.rngsubtype, false from pg_range r where ty.oid in (r.rngtypid, r.rngmultitypid)
           union all select ca.atttypid, false from pg_attribute ca
                      where ty.typtype = 'c' and ca.attrelid = ty.typrelid and ca.attnum > 0
                        and not ca.attisdropped) nxt (typid, is_base)),
-- Each expression that runs as the writer, with the table it guards. cmd lists the privileges
-- that make it run: s select, a insert, w update, d delete, t truncate; r or * any.
-- via_parent: writers of a parent run it too. skip_fn: the trigger's own function, which runs
-- without an execute check. policy: the pg_policy row, for the policy rules above.
exprs (relid, expr, classid, objid, cmd, via_parent, skip_fn, policy) as (
  select c.conrelid, format('check constraint %I', c.conname), 'pg_constraint'::regclass, c.oid, 'aw', true,
         0::oid, null::oid
    from pg_constraint c where c.contype = 'c' and c.conrelid in (select oid from tables)
  union all
  select d.adrelid,
         format('%s of column %I', case when a.attgenerated <> '' then 'generated expression' else 'default' end,
                a.attname),
         'pg_attrdef'::regclass, d.oid, 'aw', a.attgenerated <> '', 0::oid, null::oid
    from pg_attrdef d join pg_attribute a on a.attrelid = d.adrelid and a.attnum = d.adnum
   where d.adrelid in (select oid from tables)
  union all
  select i.indrelid, format('index %I', ic.relname), 'pg_class'::regclass, i.indexrelid, 'aw', true, 0::oid,
         null::oid
    from pg_index i join pg_class ic on ic.oid = i.indexrelid where i.indrelid in (select oid from tables)
  union all
  select tg.tgrelid, format('WHEN clause of trigger %I', tg.tgname), 'pg_trigger'::regclass, tg.oid,
         case when tg.tgtype & 4 <> 0 then 'a' else '' end || case when tg.tgtype & 8 <> 0 then 'd' else '' end
         || case when tg.tgtype & 16 <> 0 then 'w' else '' end || case when tg.tgtype & 32 <> 0 then 't' else '' end,
         true,
         tg.tgfoid, null::oid
    from pg_trigger tg where not tg.tgisinternal and tg.tgrelid in (select oid from tables)
  union all
  select rw.ev_class, case when rw.rulename = '_RETURN' then 'query of view' else format('rule %I', rw.rulename) end,
         'pg_rewrite'::regclass, rw.oid,
         case when rw.rulename = '_RETURN'
              then 'swd' || case when exists (select 1 from pg_options_to_table(vc.reloptions) o
                                               where o.option_name = 'check_option')
                                      or exists (select 1 from pg_depend vd
                                                  where vd.refclassid = 'pg_class'::regclass and vd.refobjid = rw.ev_class
                                                    and vd.classid = 'pg_rewrite'::regclass and vd.objid <> rw.oid)
                                 then 'a' else '' end
              when rw.ev_type = '2' then 'w' when rw.ev_type = '3' then 'a' when rw.ev_type = '4' then 'd'
              else 'r' end, false, 0::oid,
         null::oid
    from pg_rewrite rw join pg_class vc on vc.oid = rw.ev_class where rw.ev_class in (select oid from tables)
  union all
  select ct.relid, format('check constraint %I of domain %s on column %I', dc.conname, dc.contypid::regtype, a.attname),
         'pg_constraint'::regclass, dc.oid, 'aw', true, 0::oid, null::oid
    from col_types ct join pg_constraint dc on dc.contypid = ct.typid and dc.contype = 'c'
         join pg_attribute a on a.attrelid = ct.relid and a.attnum = ct.colnum
  union all
  select ct.relid, format('default of domain %s on column %I', ct.typid::regtype, a.attname), 'pg_type'::regclass,
         ct.typid, 'aw', false, 0::oid, null::oid
    from col_types ct join pg_type ty on ty.oid = ct.typid
         join pg_attribute a on a.attrelid = ct.relid and a.attnum = ct.colnum
   where ct.top and not ct.shadowed and ty.typtype = 'd' and ty.typdefaultbin is not null
     and not exists (select 1 from pg_attrdef d where d.adrelid = ct.relid and d.adnum = ct.colnum)
  union all
  select pl.polrelid, format('policy %I', pl.polname), 'pg_policy'::regclass, pl.oid, pl.polcmd::text, false,
         0::oid, pl.oid
    from pg_policy pl where pl.polrelid in (select oid from tables)),
-- What each expression uses: functions, the functions behind operators, sequences, and (for
-- policies and security_invoker views' queries only) the other tables, and columns of them, that
-- it reads.
uses (relid, cmd, via_parent, policy, expr, kind, ref, sub) as (
  select e.relid, e.cmd, e.via_parent, e.policy, e.expr, 'function', d.refobjid, 0
    from exprs e join pg_depend d on d.classid = e.classid and d.objid = e.objid
   where d.refclassid = 'pg_proc'::regclass and d.refobjid <> e.skip_fn
  union all
  select e.relid, e.cmd, e.via_parent, e.policy, e.expr, 'function', o.oprcode::oid, 0
    from exprs e join pg_depend d on d.classid = e.classid and d.objid = e.objid
         join pg_operator o on d.refclassid = 'pg_operator'::regclass and o.oid = d.refobjid
  union all
  select e.relid, e.cmd, e.via_parent, e.policy, e.expr, 'sequence', d.refobjid, 0
    from exprs e join pg_depend d on d.classid = e.classid and d.objid = e.objid
         join pg_class s on d.refclassid = 'pg_class'::regclass and s.oid = d.refobjid and s.relkind = 'S'
  union all
  select e.relid, e.cmd, e.via_parent, e.policy, e.expr, 'relation', d.refobjid, d.refobjsubid
    from exprs e join pg_depend d on d.classid = e.classid and d.objid = e.objid
         join pg_class rc on d.refclassid = 'pg_class'::regclass and rc.oid = d.refobjid
   where (e.policy is not null
          or (e.expr = 'query of view'
              and coalesce((select o.option_value::boolean
                              from pg_class v cross join pg_options_to_table(v.reloptions) o
                             where v.oid = e.relid and o.option_name = 'security_invoker'), false)))
     and d.deptype = 'n' and d.refobjid <> e.relid
     and rc.relkind in ('r', 'p', 'v', 'm', 'f'))
select t.tbl, u.expr,
       case when u.kind = 'function' then format('function %s', u.ref::regprocedure)
            when u.kind = 'sequence' then format('sequence %s', u.ref::regclass)
            when u.sub = 0 then format('relation %s', u.ref::regclass)
            else format('column %I of %s', (select attname from pg_attribute
                                              where attrelid = u.ref and attnum = u.sub), u.ref::regclass) end,
       r.rolname
  from uses u join tables t on t.oid = u.relid
       left join pg_policy pl on pl.oid = u.policy
       cross join roles r
 where case u.kind
         when 'function' then not has_function_privilege(r.oid, u.ref, 'execute')
         when 'sequence' then not has_sequence_privilege(r.oid, u.ref, 'usage,update')
         else case when u.sub = 0 then not has_any_column_privilege(r.oid, u.ref, 'select')
                   else not has_column_privilege(r.oid, u.ref, u.sub::smallint, 'select') end end
   and exists (select 1 from ancestors an
                where an.relid = u.relid and (u.via_parent or an.anc = u.relid)
                  and ((u.cmd ~ 's' and has_any_column_privilege(r.oid, an.anc, 'select'))
                       or (u.cmd ~ 'a' and has_any_column_privilege(r.oid, an.anc, 'insert'))
                       or (u.cmd ~ 'w' and has_any_column_privilege(r.oid, an.anc, 'update'))
                       or (u.cmd ~ 'd' and has_table_privilege(r.oid, an.anc, 'delete'))
                       or (u.cmd ~ 't' and has_table_privilege(r.oid, an.anc, 'truncate'))
                       or (u.cmd ~ '[r*]' and (has_any_column_privilege(r.oid, an.anc, 'select,insert,update')
                                               or has_table_privilege(r.oid, an.anc, 'delete')))))
   and (pl.oid is null
        or (not r.rolbypassrls
            and (not pg_has_role(r.oid, t.relowner, 'usage') or t.relforcerowsecurity)
            and (0::oid = any (pl.polroles)
                 or exists (select 1 from unnest(pl.polroles) pr where pg_has_role(r.oid, pr, 'usage')))));

-- Write routes that check table privileges as another role (ADR 0043), in any schema, that reach
-- public or private: a view without security_invoker that a role other than its owner (or a role
-- inheriting the owner) can write automatically, and any rule other than a view's _RETURN rule.
-- A relation reaches public or private when it is there, is a partition or inheritance parent of
-- one that does, or is a view whose query reads one that does; a rule when it is on, or names,
-- such a relation. A view command that an
-- INSTEAD OF trigger handles is not counted: the trigger's function is security definer (gate A),
-- so what it writes runs as its owner. Supabase's default privileges give service_role every
-- privilege on a new public view, so a simple view needs security_invoker or that grant revoked.
create temp view write_route_gaps (rel, problem) as
with recursive
reach (oid) as (
  select c.oid from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname in ('public', 'private')
  union
  select nxt.oid from reach r
         cross join lateral (
           select rw.ev_class from pg_depend d
                  join pg_rewrite rw on rw.oid = d.objid and rw.rulename = '_RETURN'
            where d.refclassid = 'pg_class'::regclass and d.refobjid = r.oid and d.classid = 'pg_rewrite'::regclass
           union all
           select i.inhparent from pg_inherits i where i.inhrelid = r.oid) nxt (oid)),
-- Each command a view can be written with automatically: bit of pg_relation_is_updatable, the
-- privilege, and the INSTEAD OF trigger type bit (tgtype: 4 insert, 8 delete, 16 update).
cmds (bit, priv, tgbit) as (values (8, 'insert', 4), (4, 'update', 16), (16, 'delete', 8))
select format('%I.%I', n.nspname, c.relname), format('view without security_invoker that %s can write', r.rolname)
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
       cross join pg_roles r
 where c.relkind = 'v' and c.oid in (select oid from reach)
   and not coalesce((select o.option_value::boolean from pg_options_to_table(c.reloptions) o
                      where o.option_name = 'security_invoker'), false)
   and not r.rolsuper and r.rolname !~ '^pg_' and not pg_has_role(r.oid, c.relowner, 'usage')
   and exists (select 1 from cmds m
                where pg_relation_is_updatable(c.oid, false) & m.bit <> 0
                  and case m.priv when 'delete' then has_table_privilege(r.oid, c.oid, 'delete')
                                  else has_any_column_privilege(r.oid, c.oid, m.priv) end
                  and not exists (select 1 from pg_trigger tg
                                   where tg.tgrelid = c.oid and tg.tgtype & 64 <> 0 and tg.tgtype & m.tgbit <> 0))
union all
select format('%I.%I', n.nspname, c.relname), format('rule %I', rw.rulename)
  from pg_rewrite rw join pg_class c on c.oid = rw.ev_class join pg_namespace n on n.oid = c.relnamespace
 where rw.rulename <> '_RETURN'
   and exists (select 1 from pg_depend d
                where d.classid = 'pg_rewrite'::regclass and d.objid = rw.oid
                  and d.refclassid = 'pg_class'::regclass and d.refobjid in (select oid from reach));

select is_empty($$ select fn || ': ' || problem from definer_gaps $$,
  'every function in public and private is security definer with search_path = '''' (or on the invoker allowlist)');
select is_empty($$ select signature || ': ' || problem from allowlist_gaps $$,
  'every invoker allowlist entry names an invoker function in public or private and gives a reason');
select is_empty($$ select format('%s: %s uses %s, but %s can make it run and cannot use that', tbl, expr, obj, role)
                     from writer_gaps
                   union all
                   select format('%s: %s (a write route that checks table privileges as another role)', rel, problem)
                     from write_route_gaps $$,
  'everything a write-time expression, rule or policy uses is usable by every role that makes it run');

-- 30-65. The gates catch planted mistakes (rolled back with the transaction). Each planted write
-- also runs as the role the gate names, to show the gap is real: the write fails with
-- "permission denied" for the function or sequence, or succeeds where the gate reports nothing.
-- Gate A plants: an invoker function, a non-empty search_path, no search_path, an allowlisted
-- invoker function (passes), three bad allowlist entries, and objects gate A leaves out: a range
-- type's generated constructors and an aggregate.
create function public.zz_gate_invoker() returns int language sql set search_path = '' as 'select 1';
create function private.zz_gate_path() returns int language sql security definer set search_path = public
  as 'select 1';
create function private.zz_gate_nopath() returns int language sql security definer as 'select 1';
create function public.zz_gate_allowed() returns int language sql set search_path = '' as 'select 1';
create type public.zz_gate_ar as range (subtype = int4);
create aggregate public.zz_gate_agg(int) (sfunc = int4pl, stype = int);
insert into invoker_allowlist (signature, reason) values
  ('public.zz_gate_allowed()', 'planted: an allowlisted invoker function passes'),
  ('public.zz_gate_gone()', 'planted: names no function'),
  ('private.zz_gate_path()', 'planted: names a security definer function'),
  ('public.zz_gate_invoker()', ' ');

select set_eq($$ select fn, problem from definer_gaps where fn like '%zz\_gate%' $$,
  $$ values ('private.zz_gate_path()', 'search_path is not empty'),
            ('private.zz_gate_nopath()', 'search_path is not set') $$,
  'gate A reports definer functions with a non-empty or unset search_path, and skips allowlisted invokers, range constructors and aggregates');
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
create domain public.zz_gate_dd as int default private.zz_gate_int(1);
create domain public.zz_gate_dd2 as public.zz_gate_dd default 5;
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
create table public.zz_gate_wdel (a int);
create trigger zz_gate_wdel_t before delete on public.zz_gate_wdel for each row
  when (private.zz_gate_bool(old.a)) execute function private.zz_gate_trg();
insert into public.zz_gate_wdel values (1);
create table public.zz_gate_wupd (a int);
create trigger zz_gate_wupd_t before update on public.zz_gate_wupd for each row
  when (private.zz_gate_bool(new.a)) execute function private.zz_gate_trg();
create table public.zz_gate_ok (a int check (private.zz_gate_ok(a)));
create table public.zz_gate_part (a int) partition by list (a);
create table public.zz_gate_part_1 partition of public.zz_gate_part (check (private.zz_gate_bool(a)))
  for values in (1);
revoke all on public.zz_gate_part_1 from public, anon, authenticated, service_role;
create table public.zz_gate_ddef (a public.zz_gate_dd);
create table public.zz_gate_ddown (a public.zz_gate_dd default 0);
create table public.zz_gate_ddsh (a public.zz_gate_dd2);
create table public.zz_gate_ddarr (a public.zz_gate_dd[], b int);
create table public.zz_gate_pdef (a int, b int) partition by list (a);
create table public.zz_gate_pdef_1 partition of public.zz_gate_pdef (b default private.zz_gate_int(1))
  for values in (1);
revoke all on public.zz_gate_pdef_1 from public, anon, authenticated, service_role;
create table public.zz_gate_log (a int);
revoke all on public.zz_gate_log from public, anon, authenticated, service_role;
create table public.zz_gate_rule (a int);
create rule zz_gate_rule_r as on insert to public.zz_gate_rule
  do also insert into public.zz_gate_log values (private.zz_gate_int(new.a));
create table public.zz_gate_pol (a int);
create policy zz_gate_pol_ins on public.zz_gate_pol for insert to authenticated
  with check (private.zz_gate_bool(a));
create table public.zz_gate_psel (a int);
create policy zz_gate_psel_p on public.zz_gate_psel for select to public using (private.zz_gate_bool(a));
create table public.zz_gate_pupd (a int);
create policy zz_gate_pupd_p on public.zz_gate_pupd for update to public using (private.zz_gate_bool(a));
create table public.zz_gate_pdel (a int);
create policy zz_gate_pdel_p on public.zz_gate_pdel for delete to public using (private.zz_gate_bool(a));
create table public.zz_gate_pall (a int);
create policy zz_gate_pall_p on public.zz_gate_pall for all to public using (private.zz_gate_bool(a));
create table public.zz_gate_pmis (a int);
create policy zz_gate_pmis_p on public.zz_gate_pmis for update to public using (private.zz_gate_bool(a));
create table public.zz_gate_secret (a int);
revoke all on public.zz_gate_secret from public, anon, authenticated, service_role;
create table public.zz_gate_pread (a int);
create policy zz_gate_pread_p on public.zz_gate_pread for insert to authenticated
  with check (exists (select 1 from public.zz_gate_secret s where s.a = zz_gate_pread.a));
create table public.zz_gate_pown (a int);
create policy zz_gate_pown_p on public.zz_gate_pown for insert to public with check (private.zz_gate_bool(a));
create table public.zz_gate_pfrc (a int);
create policy zz_gate_pfrc_p on public.zz_gate_pfrc for insert to public with check (private.zz_gate_bool(a));
alter table public.zz_gate_pfrc force row level security;
create table public.zz_gate_pinh (a int);
create policy zz_gate_pinh_p on public.zz_gate_pinh for insert to public with check (private.zz_gate_bool(a));
insert into public.zz_gate_psel values (1);
insert into public.zz_gate_pupd values (1);
insert into public.zz_gate_pdel values (1);
revoke all on public.zz_gate_chk, public.zz_gate_def, public.zz_gate_gen, public.zz_gate_idx,
  public.zz_gate_dom, public.zz_gate_arr, public.zz_gate_op, public.zz_gate_seqt, public.zz_gate_when,
  public.zz_gate_trgfn, public.zz_gate_ok, public.zz_gate_pol, public.zz_gate_part, public.zz_gate_comp,
  public.zz_gate_rng, public.zz_gate_ddef, public.zz_gate_ddown, public.zz_gate_ddsh, public.zz_gate_ddarr,
  public.zz_gate_pdef, public.zz_gate_rule, public.zz_gate_psel, public.zz_gate_pupd, public.zz_gate_pdel,
  public.zz_gate_pall, public.zz_gate_pmis, public.zz_gate_pread, public.zz_gate_pown, public.zz_gate_pfrc,
  public.zz_gate_pinh, public.zz_gate_wdel, public.zz_gate_wupd from public, anon, authenticated, service_role;
alter table public.zz_gate_pol enable row level security;
alter table public.zz_gate_psel enable row level security;
alter table public.zz_gate_pupd enable row level security;
alter table public.zz_gate_pdel enable row level security;
alter table public.zz_gate_pall enable row level security;
alter table public.zz_gate_pmis enable row level security;
alter table public.zz_gate_pread enable row level security;
alter table public.zz_gate_pown enable row level security;
alter table public.zz_gate_pfrc enable row level security;
alter table public.zz_gate_pinh enable row level security;
-- The table owner is exempt from its policies unless the table forces RLS (postgres, the usual
-- owner, also has BYPASSRLS, so these two belong to authenticated).
-- (a new owner needs create on the schema; the grant is taken back at once)
grant create on schema public to authenticated;
alter table public.zz_gate_pown owner to authenticated;
alter table public.zz_gate_pfrc owner to authenticated;
revoke create on schema public from authenticated;
-- Roles (rolled back): zz_gate_heir inherits the owner of zz_gate_pinh, so it skips that table's
-- policy; zz_gate_noinh is a NOINHERIT member of authenticated, so zz_gate_pol's policy (to
-- authenticated) never applies to it. postgres joins both to SET ROLE to them.
create role zz_gate_owner nologin;
create role zz_gate_heir nologin inherit in role zz_gate_owner;
create role zz_gate_noinh nologin noinherit in role authenticated;
grant zz_gate_owner, zz_gate_heir, zz_gate_noinh to postgres;
grant create, usage on schema public to zz_gate_owner;
grant usage on schema public, extensions to zz_gate_heir, zz_gate_noinh;  -- extensions holds pgTAP
alter table public.zz_gate_pinh owner to zz_gate_owner;
revoke create on schema public from zz_gate_owner;
grant insert on public.zz_gate_chk, public.zz_gate_def, public.zz_gate_gen, public.zz_gate_idx,
  public.zz_gate_dom, public.zz_gate_arr, public.zz_gate_op, public.zz_gate_seqt, public.zz_gate_when,
  public.zz_gate_trgfn, public.zz_gate_ok, public.zz_gate_pol, public.zz_gate_part, public.zz_gate_comp,
  public.zz_gate_rng, public.zz_gate_ddef, public.zz_gate_ddown, public.zz_gate_ddsh, public.zz_gate_ddarr,
  public.zz_gate_pdef, public.zz_gate_rule, public.zz_gate_wupd to service_role;
grant delete on public.zz_gate_wdel to service_role;
grant insert on public.zz_gate_pol to zz_gate_noinh;
grant insert on public.zz_gate_pol, public.zz_gate_pread to authenticated;
grant select on public.zz_gate_psel, public.zz_gate_pall, public.zz_gate_pmis to authenticated, service_role;
grant update on public.zz_gate_pupd to authenticated, service_role;
grant delete on public.zz_gate_pdel to authenticated, service_role;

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
    ('public.zz_gate_wdel', 'WHEN clause of trigger zz_gate_wdel_t', 'function private.zz_gate_bool(integer)',
       'service_role'),
    ('public.zz_gate_ddef', 'default of domain zz_gate_dd on column a', 'function private.zz_gate_int(integer)',
       'service_role'),
    ('public.zz_gate_rule', 'rule zz_gate_rule_r', 'function private.zz_gate_int(integer)', 'service_role'),
    ('public.zz_gate_pol', 'policy zz_gate_pol_ins', 'function private.zz_gate_bool(integer)', 'authenticated'),
    ('public.zz_gate_psel', 'policy zz_gate_psel_p', 'function private.zz_gate_bool(integer)', 'authenticated'),
    ('public.zz_gate_pupd', 'policy zz_gate_pupd_p', 'function private.zz_gate_bool(integer)', 'authenticated'),
    ('public.zz_gate_pdel', 'policy zz_gate_pdel_p', 'function private.zz_gate_bool(integer)', 'authenticated'),
    ('public.zz_gate_pall', 'policy zz_gate_pall_p', 'function private.zz_gate_bool(integer)', 'authenticated'),
    ('public.zz_gate_pread', 'policy zz_gate_pread_p', 'column a of zz_gate_secret', 'authenticated'),
    ('public.zz_gate_pfrc', 'policy zz_gate_pfrc_p', 'function private.zz_gate_bool(integer)', 'authenticated') $$,
  'gate B reports each planted expression whose function, sequence or table a writer cannot use, and no other');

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
select throws_ok($$ delete from public.zz_gate_wdel $$, '42501',
  'permission denied for function zz_gate_bool', 'a delete trigger''s WHEN clause runs with the deleter''s grant');
select lives_ok($$ insert into public.zz_gate_wupd values (1) $$,
  'an update trigger''s WHEN clause does not run on insert');
select lives_ok($$ insert into public.zz_gate_trgfn values (1) $$,
  'a trigger''s own function runs without the writer''s execute grant (so gate B skips it)');
select lives_ok($$ insert into public.zz_gate_ok values (1) $$,
  'a granted check constraint function lets the write through (gate B reports nothing for it)');
select throws_ok($$ insert into public.zz_gate_ddef default values $$, '42501',
  'permission denied for function zz_gate_int', 'a domain default runs with the writer''s execute grant');
select lives_ok($$ insert into public.zz_gate_ddown default values;
                   insert into public.zz_gate_ddsh default values;
                   insert into public.zz_gate_ddarr (b) values (1) $$,
  'a domain default does not run under a column default, a nearer domain default or an array');
select lives_ok($$ insert into public.zz_gate_pdef (a) values (1) $$,
  'a partition''s own column default does not run for a write through its parent');
select throws_ok($$ insert into public.zz_gate_rule values (1) $$, '42501',
  'permission denied for function zz_gate_int', 'a rule action runs with the writer''s execute grant');
select lives_ok($$ select * from public.zz_gate_psel $$,
  'policies do not apply to service_role (BYPASSRLS), so gate B skips it');
reset role;
set local role authenticated;
select throws_ok($$ insert into public.zz_gate_pol values (1) $$, '42501',
  'permission denied for function zz_gate_bool', 'an insert policy runs with the writer''s execute grant');
select throws_ok($$ select * from public.zz_gate_psel $$, '42501',
  'permission denied for function zz_gate_bool', 'a select policy runs with the reader''s execute grant');
select throws_ok($$ update public.zz_gate_pupd set a = 2 $$, '42501',
  'permission denied for function zz_gate_bool', 'an update policy runs with the writer''s execute grant');
select throws_ok($$ delete from public.zz_gate_pdel $$, '42501',
  'permission denied for function zz_gate_bool', 'a delete policy runs with the writer''s execute grant');
select throws_ok($$ select * from public.zz_gate_pall $$, '42501',
  'permission denied for function zz_gate_bool', 'a policy for all commands runs with the reader''s execute grant');
select lives_ok($$ select * from public.zz_gate_pmis $$,
  'an update policy does not run for a role that can only select');
select throws_ok($$ insert into public.zz_gate_pread values (1) $$, '42501',
  'permission denied for table zz_gate_secret', 'a policy reads other tables with the writer''s grants');
select lives_ok($$ insert into public.zz_gate_pown values (1) $$,
  'the table owner skips its policies when RLS is not forced');
select throws_ok($$ insert into public.zz_gate_pfrc values (1) $$, '42501',
  'permission denied for function zz_gate_bool', 'the table owner runs its policies when RLS is forced');
reset role;
set local role zz_gate_heir;
select lives_ok($$ insert into public.zz_gate_pinh values (1) $$,
  'a role inheriting the table owner skips its policies when RLS is not forced');
reset role;
set local role zz_gate_noinh;
select throws_ok($$ insert into public.zz_gate_pol values (1) $$, '42501',
  'new row violates row-level security policy for table "zz_gate_pol"',
  'a policy to authenticated does not run for a NOINHERIT member (no policy applies, so RLS refuses the row)');
reset role;

-- 66-87. Write routes (ADR 0043). An auto-updatable view without security_invoker writes its
-- base table with the view owner's table privileges, and a rule's actions write with the rule
-- owner's, but the base table's expressions still run as the writer, who may hold no grant on
-- the base table. So gate B also fails on any such route: a view without security_invoker that a
-- role other than its owner can write, and any rule. A view's own expressions (its query and its
-- column defaults) run as the role using the view, so gate B checks views like tables.
-- zz_gate_vbase: a check no API role can run, no grants. Its routes: a view (zz_gate_v), a view
-- over that view (zz_gate_vn), a rule on a table (zz_gate_rsrc), a rule on a join view
-- (zz_gate_vr). Controls: a security_invoker view (zz_gate_vi), a join view with no rule
-- (zz_gate_vj), a view only selected (zz_gate_vro). zz_gate_vsr keeps the default privileges,
-- which give service_role every privilege on a new public view. zz_gate_vr is reported twice: its
-- instead rule makes it a view that authenticated can write (pg_relation_is_updatable counts
-- rules). zz_gate_vq is reported for Supabase's two read-only roles too: they read every relation
-- through pg_read_all_data, and its query runs as them.
create table public.zz_gate_vbase (a int check (private.zz_gate_bool(a)));
create view public.zz_gate_v as select a from public.zz_gate_vbase;
create view public.zz_gate_vn as select a from public.zz_gate_v;
create view public.zz_gate_vi with (security_invoker = true) as select a from public.zz_gate_vbase;
create view public.zz_gate_vj as select x.a from public.zz_gate_vbase x join public.zz_gate_vbase y using (a);
create view public.zz_gate_vr as select x.a from public.zz_gate_vbase x join public.zz_gate_vbase y using (a);
create rule zz_gate_vr_r as on insert to public.zz_gate_vr
  do instead insert into public.zz_gate_vbase values (new.a);
create table public.zz_gate_rsrc (a int);
create rule zz_gate_rsrc_r as on insert to public.zz_gate_rsrc
  do also insert into public.zz_gate_vbase values (new.a);
create view public.zz_gate_vro as select a from public.zz_gate_vbase;
-- zz_gate_vtrg: a join view written through an INSTEAD OF trigger whose function is security
-- definer (gate A), so the base table's check runs as the function's owner: not a write route.
create view public.zz_gate_vtrg as select x.a from public.zz_gate_vbase x join public.zz_gate_vbase y using (a);
create function private.zz_gate_vtrg_f() returns trigger language plpgsql security definer set search_path = ''
  as 'begin insert into public.zz_gate_vbase values (new.a); return new; end';
create trigger zz_gate_vtrg_t instead of insert on public.zz_gate_vtrg for each row
  execute function private.zz_gate_vtrg_f();
-- Update-only and delete-only routes (a delete trigger's WHEN clause shows the delete runs as
-- the writer), a simple view written through a definer INSTEAD OF trigger (control: Postgres
-- uses the trigger, not the automatic write), and routes from a schema other than public and
-- private into public: a view and a rule. zz_gate_api.free writes only its own schema's table
-- (control).
insert into public.zz_gate_vbase values (1);
create trigger zz_gate_vbase_d before delete on public.zz_gate_vbase for each row
  when (private.zz_gate_bool(old.a)) execute function private.zz_gate_trg();
create view public.zz_gate_vupd as select a from public.zz_gate_vbase;
create view public.zz_gate_vdel as select a from public.zz_gate_vbase;
create view public.zz_gate_vitrg as select a from public.zz_gate_vbase;
create trigger zz_gate_vitrg_t instead of insert on public.zz_gate_vitrg for each row
  execute function private.zz_gate_vtrg_f();
create schema zz_gate_api;
create view zz_gate_api.w as select a from public.zz_gate_vbase;
create table zz_gate_api.src (a int);
create rule zz_gate_api_r as on insert to zz_gate_api.src do also insert into public.zz_gate_vbase values (new.a);
create table zz_gate_api.t (a int);
-- A view on a partitioned parent outside public and private whose partition is in public.
create table zz_gate_api.parent (a int) partition by list (a);
create table public.zz_gate_vchild partition of zz_gate_api.parent (check (private.zz_gate_bool(a))) for values in (1);
create view zz_gate_api.pv as select a from zz_gate_api.parent;
create view zz_gate_api.free as select a from zz_gate_api.t;
grant usage on schema zz_gate_api to authenticated;
revoke all on zz_gate_api.w, zz_gate_api.src, zz_gate_api.t, zz_gate_api.free, zz_gate_api.parent, zz_gate_api.pv,
  public.zz_gate_vchild from public, anon, authenticated, service_role;
grant insert on zz_gate_api.w, zz_gate_api.src, zz_gate_api.free, zz_gate_api.t, zz_gate_api.pv to authenticated;
create view public.zz_gate_vsr as select a from public.zz_gate_vbase;
-- A view's own expressions: a query that calls zz_gate_bool and a column default that calls
-- zz_gate_int, both on security_invoker views over a plain table authenticated may use.
create table public.zz_gate_vplain (a int);
create view public.zz_gate_vq with (security_invoker = true) as
  select a from public.zz_gate_vplain where private.zz_gate_bool(a);
create view public.zz_gate_vdef with (security_invoker = true) as select a from public.zz_gate_vplain;
alter view public.zz_gate_vdef alter column a set default private.zz_gate_int(1);
-- A security_invoker view reads its relations with the reader's grants (zz_gate_vq2, which reads
-- zz_gate_secret); a view without it reads them with its owner's (zz_gate_vq3, control).
create view public.zz_gate_vq2 with (security_invoker = true) as
  select a from public.zz_gate_vplain where exists (select 1 from public.zz_gate_secret);
create view public.zz_gate_vq3 as
  select a from public.zz_gate_vplain where exists (select 1 from public.zz_gate_secret);
-- A plain INSERT through a view runs its query only under a check option: zz_gate_vi (insert
-- only, no check option) is not reported for reading zz_gate_vbase; zz_gate_vq4 (insert only,
-- check option) is reported for reading zz_gate_secret.
create view public.zz_gate_vq4 with (security_invoker = true, check_option = local) as
  select a from public.zz_gate_vplain where exists (select 1 from public.zz_gate_secret);
revoke all on public.zz_gate_vbase, public.zz_gate_v, public.zz_gate_vn, public.zz_gate_vi, public.zz_gate_vj,
  public.zz_gate_vr, public.zz_gate_rsrc, public.zz_gate_vro, public.zz_gate_vplain, public.zz_gate_vq,
  public.zz_gate_vdef, public.zz_gate_vtrg, public.zz_gate_vupd, public.zz_gate_vdel, public.zz_gate_vitrg,
  public.zz_gate_vq2, public.zz_gate_vq3, public.zz_gate_vq4 from public, anon, authenticated, service_role;
grant insert on public.zz_gate_vq4 to authenticated;
grant update on public.zz_gate_vupd to authenticated;
grant delete on public.zz_gate_vdel to authenticated;
grant insert on public.zz_gate_vitrg to authenticated;
grant select on public.zz_gate_vq2, public.zz_gate_vq3 to authenticated;
grant insert on public.zz_gate_v, public.zz_gate_vn, public.zz_gate_vi, public.zz_gate_vj, public.zz_gate_vr,
  public.zz_gate_rsrc, public.zz_gate_vtrg to authenticated;
grant select on public.zz_gate_vro, public.zz_gate_vsr, public.zz_gate_vq to authenticated;
grant select, insert on public.zz_gate_vplain, public.zz_gate_vdef to authenticated;

select set_eq($$ select rel, problem from write_route_gaps where rel like 'public.zz\_gate%' or rel like 'zz\_gate\_api.%' $$,
  $$ values
    ('public.zz_gate_v', 'view without security_invoker that authenticated can write'),
    ('public.zz_gate_vn', 'view without security_invoker that authenticated can write'),
    ('public.zz_gate_vsr', 'view without security_invoker that service_role can write'),
    ('public.zz_gate_vr', 'rule zz_gate_vr_r'),
    ('public.zz_gate_vr', 'view without security_invoker that authenticated can write'),
    ('public.zz_gate_rsrc', 'rule zz_gate_rsrc_r'),
    ('public.zz_gate_rule', 'rule zz_gate_rule_r'),
    ('public.zz_gate_vupd', 'view without security_invoker that authenticated can write'),
    ('public.zz_gate_vdel', 'view without security_invoker that authenticated can write'),
    ('zz_gate_api.w', 'view without security_invoker that authenticated can write'),
    ('zz_gate_api.src', 'rule zz_gate_api_r'),
    ('zz_gate_api.pv', 'view without security_invoker that authenticated can write') $$,
  'gate B reports each view without security_invoker that a non-owner can write, and each rule, and no other');
select set_eq($$ select tbl, expr, obj, role from writer_gaps
                  where tbl like 'public.zz\_gate\_v%' or tbl = 'public.zz_gate_rsrc' $$,
  $$ values
    ('public.zz_gate_vq', 'query of view', 'function private.zz_gate_bool(integer)', 'authenticated'),
    ('public.zz_gate_vq', 'query of view', 'function private.zz_gate_bool(integer)', 'supabase_read_only_user'),
    ('public.zz_gate_vq', 'query of view', 'function private.zz_gate_bool(integer)', 'supabase_etl_admin'),
    ('public.zz_gate_vdef', 'default of column a', 'function private.zz_gate_int(integer)', 'authenticated'),
    ('public.zz_gate_vq4', 'query of view', 'relation zz_gate_secret', 'authenticated'),
    ('public.zz_gate_vq2', 'query of view', 'relation zz_gate_secret', 'authenticated') $$,
  'gate B checks a view''s query and column defaults like a table''s expressions');

set local role authenticated;
select throws_ok($$ insert into public.zz_gate_v values (1) $$, '42501',
  'permission denied for function zz_gate_bool',
  'a write through a view runs the base table''s check as the writer, who has no grant on that table');
select throws_ok($$ insert into public.zz_gate_vn values (1) $$, '42501',
  'permission denied for function zz_gate_bool', 'the same holds through a view over a view');
select throws_ok($$ insert into public.zz_gate_rsrc values (1) $$, '42501',
  'permission denied for function zz_gate_bool',
  'a rule''s action runs the target table''s check as the writer, who has no grant on that table');
select throws_ok($$ insert into public.zz_gate_vr values (1) $$, '42501',
  'permission denied for function zz_gate_bool', 'the same holds for an instead rule on a view');
select throws_ok($$ insert into public.zz_gate_vi values (1) $$, '42501',
  'permission denied for table zz_gate_vbase',
  'a security_invoker view needs the writer''s own grant on its base table, which gate B already counts');
select throws_ok($$ insert into public.zz_gate_vj values (1) $$, '55000',
  'cannot insert into view "zz_gate_vj"', 'a join view with no rule or trigger cannot be written');
select lives_ok($$ insert into public.zz_gate_vtrg values (1) $$,
  'a view written through a security definer INSTEAD OF trigger runs the base table''s check as the function''s owner');
select throws_ok($$ update public.zz_gate_vupd set a = 2 $$, '42501',
  'permission denied for function zz_gate_bool', 'an update through a view runs the base table''s check as the writer');
select throws_ok($$ delete from public.zz_gate_vdel $$, '42501',
  'permission denied for function zz_gate_bool',
  'a delete through a view runs the base table''s delete trigger WHEN clause as the writer');
select lives_ok($$ insert into public.zz_gate_vitrg values (1) $$,
  'a simple view with a definer INSTEAD OF trigger is written by the trigger, as the function''s owner');
select throws_ok($$ insert into zz_gate_api.w values (1) $$, '42501',
  'permission denied for function zz_gate_bool', 'a view in another schema writes a public table the same way');
select throws_ok($$ insert into zz_gate_api.src values (1) $$, '42501',
  'permission denied for function zz_gate_bool', 'a rule in another schema writes a public table the same way');
select throws_ok($$ insert into zz_gate_api.pv values (1) $$, '42501',
  'permission denied for function zz_gate_bool',
  'a view on a parent in another schema writes a public partition the same way');
select throws_ok($$ insert into public.zz_gate_vq4 values (1) $$, '42501',
  'permission denied for table zz_gate_secret', 'an insert through a view with a check option runs its query');
select throws_ok($$ select * from public.zz_gate_vq2 $$, '42501',
  'permission denied for table zz_gate_secret', 'a security_invoker view reads its relations with the reader''s grants');
select lives_ok($$ select * from public.zz_gate_vq3 $$,
  'a view without security_invoker reads its relations with its owner''s grants');
select lives_ok($$ select * from public.zz_gate_vro $$,
  'a view without security_invoker that a role may only select is not a write route');
select throws_ok($$ select * from public.zz_gate_vq $$, '42501',
  'permission denied for function zz_gate_bool', 'a view''s query runs with the reader''s execute grant');
select throws_ok($$ insert into public.zz_gate_vdef default values $$, '42501',
  'permission denied for function zz_gate_int', 'a view''s column default runs with the writer''s execute grant');
reset role;
set local role service_role;
select throws_ok($$ insert into public.zz_gate_vsr values (1) $$, '42501',
  'permission denied for function zz_gate_bool',
  'the default privileges let service_role write a new public view, and the base table''s check runs as service_role');
reset role;

select * from finish();
rollback;
