-- M6 issue #250: the orphan-objects script (ADR 0057) reads public.files.object_path with the
-- secret key (service_role) through the REST API. Hosted projects give service_role no SELECT on
-- new public tables (measured on porchlet-r6: default ACL service_role=Dxtm), the local stack gives
-- every privilege, so the grant must be explicit and the same on both.
--   * AC2: service_role may select object_path, has no table-level read or write on public.files,
--     and no column privilege on any other column.
-- Locked (ADR 0049): merged before the migration; #250's PR moves it to supabase/tests/database/.
-- Covers: public.files
begin;
select plan(4);

select ok(has_column_privilege('service_role', 'public.files', 'object_path', 'select'),
  'service_role can select files.object_path');
select ok(not has_table_privilege('service_role', 'public.files', 'select'),
  'service_role has no table-level select on files');
select ok(not (has_table_privilege('service_role', 'public.files', 'insert')
            or has_table_privilege('service_role', 'public.files', 'update')
            or has_table_privilege('service_role', 'public.files', 'delete')),
  'service_role has no insert, update or delete on files');
select is((select array_agg(a.attname::text order by a.attname)
             from pg_attribute a
            where a.attrelid = 'public.files'::regclass and a.attnum > 0 and not a.attisdropped
              and (has_column_privilege('service_role', a.attrelid, a.attnum, 'select')
                or has_column_privilege('service_role', a.attrelid, a.attnum, 'insert')
                or has_column_privilege('service_role', a.attrelid, a.attnum, 'update'))),
  array['object_path'],
  'object_path is the only column service_role can use');

select * from finish();
rollback;
