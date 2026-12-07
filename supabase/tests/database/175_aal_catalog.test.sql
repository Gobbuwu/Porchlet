-- M4 issue #110, ADR 0050 decision 2, threat T3 (spec #104 D2): the catalog rule that no table and
-- no definer function slips past the second factor. Read from the catalog, so a table or function
-- a later migration adds is held to it with no edit here (the same way ADR 0038 holds grants).
--   1. Every table in public has a restrictive policy for all commands, to authenticated only,
--      whose USING and WITH CHECK call private.mfa_ok().
--   2. Every function in public that is security definer and that authenticated can execute has
--      private.mfa_ok() in its body and raises mfa_required, except the exempt list below.
--   3. The helpers exist and behave: private.aal2() and private.mfa_ok() (truth table).
--   4. The detection itself works: a planted table without the policy, and a planted definer
--      function without the check, are both found.
--
-- Exempt list (nothing else may be added without a new ADR):
--   rate_limit_take, rate_limit_release: key-gated and called by anon before anyone has signed in
--   (ADR 0022); the caller has no session, so there is no factor to check, and the key check is
--   their gate. setup_locked: read by /setup before anyone has signed in (ADR 0056); returns one
--   boolean and names no one. Test 8 requires every exempt function to be executable by anon, so a function
--   that is only for signed-in users can't hide on this list.
-- Everything else authenticated can call is checked, including is_instance_admin (the app calls it
-- with the user's session) and clear_unconfirmed_signup, accept_invitation and the file and
-- approval functions: each reads or changes data on behalf of a signed-in user.
-- Locked (ADR 0049): merged before the migration; #110's PR moves it to supabase/tests/database/
-- unchanged. The behaviour side is 170_aal.test.sql.
begin;
select plan(17);

-- Tables in public with no restrictive all-commands policy to authenticated that calls mfa_ok in
-- both USING and WITH CHECK.
create function pg_temp.tables_without_mfa_policy() returns setof text language sql as $$
  select t.tablename::text from pg_tables t
   where t.schemaname = 'public'
     and not exists (
       select 1 from pg_policies p
        where p.schemaname = 'public' and p.tablename = t.tablename
          and p.permissive = 'RESTRICTIVE' and p.cmd = 'ALL'
          and p.roles = array['authenticated']::name[]
          and p.qual like '%mfa_ok%' and p.with_check like '%mfa_ok%')
   order by 1
$$;

-- Definer functions in public that authenticated can execute and that lack the check, apart from
-- the exempt three.
create function pg_temp.functions_without_mfa_check() returns setof text language sql as $$
  select p.oid::regprocedure::text from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.prosecdef
     and has_function_privilege('authenticated', p.oid, 'execute')
     and p.proname not in ('rate_limit_take', 'rate_limit_release', 'setup_locked')
     and (p.prosrc not like '%private.mfa_ok()%' or p.prosrc not like '%mfa_required%')
   order by 1
$$;

-- 1-2. The real catalog.
select is_empty($$ select * from pg_temp.tables_without_mfa_policy() $$,
  'every table in public has a restrictive all-commands policy for authenticated that calls mfa_ok');
select is_empty($$ select * from pg_temp.functions_without_mfa_check() $$,
  'every definer function in public that authenticated can execute checks private.mfa_ok() and raises mfa_required (except the three exempt)');

-- 3. The policy is one per table and named <table>_mfa_ok, so a reader finds it.
select is_empty(
  $$ select t.tablename from pg_tables t
      where t.schemaname = 'public'
        and not exists (select 1 from pg_policies p
                         where p.schemaname = 'public' and p.tablename = t.tablename
                           and p.policyname = t.tablename || '_mfa_ok') $$,
  'each policy is named <table>_mfa_ok');

-- 4-5. The two tables ADR 0050 names are all there is today, so a test that finds nothing is not a
-- test that looked at nothing.
select is(array(select tablename::text from pg_tables where schemaname = 'public' order by 1),
  array['approvals', 'files', 'invitations', 'profiles', 'projects', 'workspace_members', 'workspaces'],
  'public holds the seven M2 and M3 tables (a new table gets its policy and is added here by its own ticket)');
select cmp_ok((select count(*) from pg_policies where schemaname = 'public' and permissive = 'RESTRICTIVE'),
  '>=', 7::bigint, 'at least seven restrictive policies exist in public');

-- 6-7. The exempt functions exist and are the only definer functions anon can execute in public.
select results_eq(
  $$ select p.proname::text collate "default" from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.prosecdef and has_function_privilege('anon', p.oid, 'execute')
      order by 1 $$,
  -- setup_locked comes with the M5 setup migration (#148); 200_setup pins that it exists.
  $$ select f from (values ('rate_limit_release'), ('rate_limit_take'), ('setup_locked')) v(f)
      where f <> 'setup_locked' or to_regprocedure('public.setup_locked()') is not null order by 1 $$,
  'the exempt functions are exactly the definer functions anon can execute');
select ok(has_function_privilege('authenticated', 'public.rate_limit_take(text,text,text[],integer[],integer[])', 'execute')
      and has_function_privilege('authenticated', 'public.rate_limit_release(text,bigint[])', 'execute'),
  'the exempt functions are also executable by authenticated (they are why the exemption exists)');

-- 8. Every exempt function is anon-callable (the justification above, checked).
select is_empty(
  $$ select n from unnest(array['rate_limit_take', 'rate_limit_release']
        || case when to_regprocedure('public.setup_locked()') is not null then array['setup_locked'] else '{}' end) n
      where not exists (select 1 from pg_proc p join pg_namespace s on s.oid = p.pronamespace
                         where s.nspname = 'public' and p.proname = n
                           and has_function_privilege('anon', p.oid, 'execute')) $$,
  'every exempt function is executable by anon');

-- 9-12. The helpers: definer, empty search_path, stable, executable by authenticated, not by anon.
select results_eq(
  $$ select p.oid::regprocedure::text collate "default", p.prosecdef, p.proconfig = array['search_path=""'],
            p.provolatile = 's', has_function_privilege('authenticated', p.oid, 'execute'),
            has_function_privilege('anon', p.oid, 'execute')
       from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'private' and p.proname in ('aal2', 'mfa_ok') order by 1 $$,
  $$ values ('private.aal2()'::text, true, true, true, true, false),
            ('private.mfa_ok()', true, true, true, true, false) $$,
  'private.aal2() and private.mfa_ok(): definer, empty search_path, stable, authenticated only');

-- Truth table. U1 has no factor, U2 a verified one, U3 an unverified one (enrolment not finished).
insert into auth.users (id, email, email_confirmed_at) values
  ('00000000-0000-4000-a000-000000017501', 'u1@example.test', now()),
  ('00000000-0000-4000-a000-000000017502', 'u2@example.test', now()),
  ('00000000-0000-4000-a000-000000017503', 'u3@example.test', now());
insert into auth.mfa_factors (id, user_id, friendly_name, factor_type, status, created_at, updated_at) values
  ('00000000-0000-4000-b000-000000017502', '00000000-0000-4000-a000-000000017502', 'phone', 'totp', 'verified', now(), now()),
  ('00000000-0000-4000-b000-000000017503', '00000000-0000-4000-a000-000000017503', 'phone', 'totp', 'unverified', now(), now());
create function pg_temp.as_user(p_uid text, p_aal text) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated', 'aal', p_aal)::text, true);
$$;
grant execute on function pg_temp.as_user(text, text) to authenticated;

set local role authenticated;
select pg_temp.as_user('00000000-0000-4000-a000-000000017501', 'aal1');
select results_eq($$ select private.aal2(), private.mfa_ok() $$, $$ values (false, true) $$,
  'no factor at AAL1: not aal2, mfa_ok');
select pg_temp.as_user('00000000-0000-4000-a000-000000017502', 'aal1');
select results_eq($$ select private.aal2(), private.mfa_ok() $$, $$ values (false, false) $$,
  'verified factor at AAL1: not aal2, not mfa_ok');
select pg_temp.as_user('00000000-0000-4000-a000-000000017502', 'aal2');
select results_eq($$ select private.aal2(), private.mfa_ok() $$, $$ values (true, true) $$,
  'verified factor at AAL2: aal2, mfa_ok');
select pg_temp.as_user('00000000-0000-4000-a000-000000017503', 'aal1');
select results_eq($$ select private.aal2(), private.mfa_ok() $$, $$ values (false, true) $$,
  'an unverified factor does not count: not aal2, mfa_ok');
select pg_temp.as_user('00000000-0000-4000-a000-000000017501', 'aal2');
select results_eq($$ select private.aal2(), private.mfa_ok() $$, $$ values (true, true) $$,
  'no factor with an aal2 claim: aal2, mfa_ok');
reset role;
select set_config('request.jwt.claims', '{"role":"anon"}', true);

-- 15-17: planted table and function. Both are made as postgres and rolled back.
create table public.planted_table (id int);
alter table public.planted_table enable row level security;
create function public.planted_definer() returns int language sql security definer set search_path = ''
  as $$ select 1 $$;
grant execute on function public.planted_definer() to authenticated;
select results_eq($$ select * from pg_temp.tables_without_mfa_policy() $$, $$ values ('planted_table') $$,
  'detection: a planted table with no mfa_ok policy is found');
select results_eq($$ select * from pg_temp.functions_without_mfa_check() $$, $$ values ('planted_definer()') $$,
  'detection: a planted definer function with no mfa_ok check is found');
create policy planted_table_mfa_ok on public.planted_table as restrictive for all to authenticated
  using (true) with check (true);
select results_eq($$ select * from pg_temp.tables_without_mfa_policy() $$, $$ values ('planted_table') $$,
  'detection: a restrictive policy that does not call mfa_ok does not count');
select * from finish();
rollback;
