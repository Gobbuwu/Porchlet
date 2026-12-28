-- Audit ticket #269 (spec #260: US9): the secret key's role, service_role, holds only the rights the
-- migrations grant, so the local stack and a hosted project refuse and allow the same calls.
-- Supabase's default privileges differ between the two (ADR 0063: the local stack gives service_role
-- every privilege on a new public table, porchlet-r6 gave Dxtm), so nothing may rest on them.
--   * AC1: what service_role may do in public and private, object by object, and nothing on new ones.
-- Locked (ADR 0049): merged before the migration; #269's PR moves it to supabase/tests/database/.
-- When a test here fails, don't lean on a default: grant the one right the code needs in a migration
-- and add it to the list below, or revoke the one it doesn't need.
-- Covers: public.files
begin;
select plan(7);

-- Objects made the way a later migration makes them: as postgres, with no grant of their own.
create table public.zz_sr_table (id bigint generated always as identity, a int);
create view public.zz_sr_view with (security_invoker = true) as select a from public.zz_sr_table;
create sequence public.zz_sr_seq;
create function public.zz_sr_function() returns int language sql set search_path = '' as 'select 1';
create table private.zz_sr_table (a int);
create sequence private.zz_sr_seq;
create function private.zz_sr_function() returns int language sql set search_path = '' as 'select 1';

create temp view service_role_tables (obj, priv) as
select n.nspname || '.' || c.relname, p.priv
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
       cross join unnest(array['select', 'insert', 'update', 'delete', 'truncate', 'references', 'trigger', 'maintain']) p (priv)
 where n.nspname in ('public', 'private') and c.relkind in ('r', 'p', 'v', 'm', 'f')
   and has_table_privilege('service_role', c.oid, p.priv);
create temp view service_role_columns (obj, col, priv) as
select n.nspname || '.' || c.relname, a.attname::text, p.priv
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
       join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
       cross join unnest(array['select', 'insert', 'update', 'references']) p (priv)
 where n.nspname in ('public', 'private') and c.relkind in ('r', 'p', 'v', 'm', 'f')
   and has_column_privilege('service_role', c.oid, a.attnum, p.priv)
   and not has_table_privilege('service_role', c.oid, p.priv);
create temp view service_role_sequences (obj) as
select n.nspname || '.' || c.relname
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
 where n.nspname in ('public', 'private')
   -- case: has_sequence_privilege errors on anything but a sequence, and "and" has no fixed order.
   and case when c.relkind = 'S' then has_sequence_privilege('service_role', c.oid, 'usage,select,update') end;
create temp view service_role_functions (obj) as
select n.nspname || '.' || p.proname
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
 where n.nspname in ('public', 'private') and has_function_privilege('service_role', p.oid, 'execute');

-- 1-4. What exists today.
select is_empty($$ select obj, priv from service_role_tables where obj not like '%.zz\_sr\_%' $$,
  'service_role has no right on a whole table or view in public or private (if it has: revoke it in a migration, or grant only the columns the code uses)');
select set_eq($$ select obj, col, priv from service_role_columns where obj not like '%.zz\_sr\_%' $$,
  $$ values ('public.files', 'object_path', 'select') $$,
  'the only column service_role can use is files.object_path, for the orphan-objects script (ADR 0063)');
select is_empty($$ select obj from service_role_sequences where obj not like '%.zz\_sr\_%' $$,
  'service_role can use no sequence in public or private (if it can: revoke it in a migration)');
select set_eq($$ select obj from service_role_functions where obj not like '%.zz\_sr\_%' $$,
  $$ values ('private.valid_text') $$,
  'the only function service_role can execute is private.valid_text, ADR 0046 (if it can run another: revoke that in a migration)');

-- 5-7. What the next migration makes: nothing until it says so.
select is_empty($$ select obj, priv from service_role_tables where obj like '%.zz\_sr\_%' $$,
  'a new table or view gives service_role nothing (if it does: revoke the default privilege in a migration)');
select is_empty($$ select obj from service_role_sequences where obj like '%.zz\_sr\_%' $$,
  'a new sequence gives service_role nothing (if it does: revoke the default privilege in a migration)');
select is_empty($$ select obj from service_role_functions where obj like '%.zz\_sr\_%' $$,
  'a new function gives service_role nothing (if it does: revoke the default privilege in a migration)');

select * from finish();
rollback;
