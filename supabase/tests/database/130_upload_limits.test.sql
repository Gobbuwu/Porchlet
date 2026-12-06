-- Issue #61, ADR 0036 decision 2 and ADR 0034: the limits add_file applies to every upload. The
-- type list (exact, on the bucket and in add_file), the 4 MiB cap, the 200 MB workspace quota
-- (every row's size_bytes, in any state) and 30 uploads an hour per account, counted in a private
-- log that deletes don't shrink. Each refusal by its exact key, through direct calls as the member.
-- Two calls at the quota and rate edges at once are in scripts/ci/db-race-check.sh.
-- Covers: private.file_uploads
begin;
select plan(47);

-- Users: A owns X (project P, archived project Q), C and D are clients of X, D is also a client of
-- Y; B owns Y (project PY); F owns Z (project PZ) and G is a client of Z; E belongs to nothing.
insert into auth.users (id, email, email_confirmed_at) values
  ('00000000-0000-4000-a000-00000000010a', 'a@example.test', now()),
  ('00000000-0000-4000-a000-00000000010b', 'b@example.test', now()),
  ('00000000-0000-4000-a000-00000000010c', 'c@example.test', now()),
  ('00000000-0000-4000-a000-00000000010d', 'd@example.test', now()),
  ('00000000-0000-4000-a000-00000000010e', 'e@example.test', now()),
  ('00000000-0000-4000-a000-00000000010f', 'f@example.test', now()),
  ('00000000-0000-4000-a000-000000000110', 'g@example.test', now());
insert into public.workspaces (id, name, created_by) values
  ('00000000-0000-4000-c000-0000000001f1', 'X', '00000000-0000-4000-a000-00000000010a'),
  ('00000000-0000-4000-c000-0000000001f2', 'Y', '00000000-0000-4000-a000-00000000010b'),
  ('00000000-0000-4000-c000-0000000001f3', 'Z', '00000000-0000-4000-a000-00000000010f');
insert into public.workspace_members (workspace_id, user_id, role) values
  ('00000000-0000-4000-c000-0000000001f1', '00000000-0000-4000-a000-00000000010a', 'owner'),
  ('00000000-0000-4000-c000-0000000001f1', '00000000-0000-4000-a000-00000000010c', 'client'),
  ('00000000-0000-4000-c000-0000000001f1', '00000000-0000-4000-a000-00000000010d', 'client'),
  ('00000000-0000-4000-c000-0000000001f2', '00000000-0000-4000-a000-00000000010b', 'owner'),
  ('00000000-0000-4000-c000-0000000001f2', '00000000-0000-4000-a000-00000000010d', 'client'),
  ('00000000-0000-4000-c000-0000000001f3', '00000000-0000-4000-a000-00000000010f', 'owner'),
  ('00000000-0000-4000-c000-0000000001f3', '00000000-0000-4000-a000-000000000110', 'client');
insert into public.projects (id, workspace_id, name, status) values
  ('00000000-0000-4000-d000-0000000001f1', '00000000-0000-4000-c000-0000000001f1', 'P', 'active'),
  ('00000000-0000-4000-d000-0000000001f3', '00000000-0000-4000-c000-0000000001f1', 'Q', 'archived'),
  ('00000000-0000-4000-d000-0000000001f2', '00000000-0000-4000-c000-0000000001f2', 'PY', 'active'),
  ('00000000-0000-4000-d000-0000000001f4', '00000000-0000-4000-c000-0000000001f3', 'PZ', 'active');

create function pg_temp.as_user(p_uid text) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated', 'aal', 'aal2')::text, true);
$$;
grant execute on function pg_temp.as_user(text) to authenticated;

-- The bucket's list, read here as postgres (storage.buckets has RLS on, and no policy lets a login
-- read it), and add_file into P for each type on it, as the caller; returns how many it accepted.
create temp table bucket_types as
  select unnest(b.allowed_mime_types) as t from storage.buckets b where b.id = 'deliverables';
grant select on bucket_types to authenticated;
create function pg_temp.add_each_bucket_type() returns int language plpgsql as $$
declare
  v_type text;
  v_n int := 0;
begin
  for v_type in select t from bucket_types loop
    perform public.add_file('00000000-0000-4000-d000-0000000001f1', 'f', 1, v_type);
    v_n := v_n + 1;
  end loop;
  return v_n;
end;
$$;
grant execute on function pg_temp.add_each_bucket_type() to authenticated;

-- 1-3. The type list (ADR 0034) on the bucket, exactly; no script-capable type or wildcard on it.
select is(
  (select array(select unnest(b.allowed_mime_types) order by 1) from storage.buckets b where b.id = 'deliverables'),
  array['application/msword', 'application/pdf', 'application/vnd.ms-excel', 'application/vnd.ms-powerpoint',
        'application/vnd.oasis.opendocument.presentation', 'application/vnd.oasis.opendocument.spreadsheet',
        'application/vnd.oasis.opendocument.text',
        'application/vnd.openxmlformats-officedocument.presentationml.presentation',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        'application/zip', 'audio/mpeg', 'image/gif', 'image/jpeg', 'image/png', 'image/webp',
        'text/csv', 'text/plain', 'video/mp4']::text[],
  'the deliverables bucket allows exactly ADR 0034''s 19 types');
select is_empty(
  $$ select t from storage.buckets b, unnest(b.allowed_mime_types) t
      where b.id = 'deliverables' and (t ~* 'svg|html|script|\*|(^|[/+])xml$' or t !~ '^[a-z0-9.+-]+/[a-z0-9.+-]+$') $$,
  'no SVG, HTML, XML, script or wildcard type, and no type with parameters or upper case, is on the list');
select is((select file_size_limit from storage.buckets where id = 'deliverables'), 4194304::bigint,
  'the bucket''s size limit is still the 4 MiB cap');

-- 4-20. add_file takes every type on the bucket's list and refuses others, compared exactly.
set local role authenticated;
select pg_temp.as_user('00000000-0000-4000-a000-00000000010a');
select is(pg_temp.add_each_bucket_type(), 19, 'add_file accepts each of the bucket''s 19 types');
select throws_ok($$ select public.add_file('00000000-0000-4000-d000-0000000001f1', 'x.svg', 1, 'image/svg+xml') $$,
  'P0001', 'type_not_allowed', 'add_file refuses SVG');
select throws_ok($$ select public.add_file('00000000-0000-4000-d000-0000000001f1', 'x.html', 1, 'text/html') $$,
  'P0001', 'type_not_allowed', 'add_file refuses HTML');
select throws_ok($$ select public.add_file('00000000-0000-4000-d000-0000000001f1', 'x.xhtml', 1, 'application/xhtml+xml') $$,
  'P0001', 'type_not_allowed', 'add_file refuses XHTML');
select throws_ok($$ select public.add_file('00000000-0000-4000-d000-0000000001f1', 'x.xml', 1, 'application/xml') $$,
  'P0001', 'type_not_allowed', 'add_file refuses application/xml');
select throws_ok($$ select public.add_file('00000000-0000-4000-d000-0000000001f1', 'x.xml', 1, 'text/xml') $$,
  'P0001', 'type_not_allowed', 'add_file refuses text/xml');
select throws_ok($$ select public.add_file('00000000-0000-4000-d000-0000000001f1', 'x.js', 1, 'text/javascript') $$,
  'P0001', 'type_not_allowed', 'add_file refuses JavaScript');
select throws_ok($$ select public.add_file('00000000-0000-4000-d000-0000000001f1', 'x', 1, 'application/octet-stream') $$,
  'P0001', 'type_not_allowed', 'add_file refuses application/octet-stream (the app''s type for an unknown file)');
select throws_ok($$ select public.add_file('00000000-0000-4000-d000-0000000001f1', 'x.png', 1, 'image/png; charset=x') $$,
  'P0001', 'type_not_allowed', 'add_file refuses a listed type with parameters (Storage''s own check accepts it, S12)');
select throws_ok($$ select public.add_file('00000000-0000-4000-d000-0000000001f1', 'x.png', 1, 'IMAGE/PNG') $$,
  'P0001', 'type_not_allowed', 'add_file refuses a listed type in upper case');
select throws_ok($$ select public.add_file('00000000-0000-4000-d000-0000000001f1', 'x.png', 1, ' image/png') $$,
  'P0001', 'type_not_allowed', 'add_file refuses a listed type with a leading space');
select throws_ok($$ select public.add_file('00000000-0000-4000-d000-0000000001f1', 'x', 1, '*/*') $$,
  'P0001', 'type_not_allowed', 'add_file refuses a wildcard');
select throws_ok($$ select public.add_file('00000000-0000-4000-d000-0000000001f1', 'x', 1, '') $$,
  'P0001', 'type_not_allowed', 'add_file refuses an empty type');
select throws_ok($$ select public.add_file('00000000-0000-4000-d000-0000000001f1', 'x', 1, null) $$,
  'P0001', 'type_not_allowed', 'add_file refuses a null type');
select throws_ok($$ select public.add_file('00000000-0000-4000-d000-0000000001f1', 'x.txt', 1, E'text/plain\n') $$,
  'P0001', 'type_not_allowed', 'add_file refuses a listed type with a line break');
-- Authorization comes first: an outsider or an archived project gets the same answer as before.
select pg_temp.as_user('00000000-0000-4000-a000-00000000010e');
select throws_ok($$ select public.add_file('00000000-0000-4000-d000-0000000001f1', 'x.svg', 1, 'image/svg+xml') $$,
  '42501', 'not_allowed', 'an outsider with a refused type still gets not_allowed');
select pg_temp.as_user('00000000-0000-4000-a000-00000000010a');
select throws_ok($$ select public.add_file('00000000-0000-4000-d000-0000000001f3', 'x', 99999999, 'image/svg+xml') $$,
  'P0001', 'project_archived', 'an archived project gets project_archived whatever the type or size');

-- 21-25. The cap: 4 MiB (4,194,304 bytes) per file.
select pg_temp.as_user('00000000-0000-4000-a000-00000000010c');
select lives_ok($$ select public.add_file('00000000-0000-4000-d000-0000000001f1', 'max.zip', 4194304, 'application/zip') $$,
  'add_file accepts a file of exactly 4 MiB');
select throws_ok($$ select public.add_file('00000000-0000-4000-d000-0000000001f1', 'big.zip', 4194305, 'application/zip') $$,
  'P0001', 'file_too_large', 'add_file refuses 4 MiB and one byte');
select throws_ok($$ select public.add_file('00000000-0000-4000-d000-0000000001f1', 'big.zip', 9223372036854775807, 'application/zip') $$,
  'P0001', 'file_too_large', 'add_file refuses the largest bigint');
select throws_ok($$ select public.add_file('00000000-0000-4000-d000-0000000001f1', 'big.zip', null, 'application/zip') $$,
  'P0001', 'file_too_large', 'add_file refuses a null size');
select lives_ok($$ select public.add_file('00000000-0000-4000-d000-0000000001f1', 'empty.txt', 0, 'text/plain') $$,
  'add_file accepts an empty file');
reset role;

-- 26-34. The quota: 200 MB (200,000,000 bytes) per workspace, counting every row in any state.
-- Z holds files 10 bytes short of it, in all three states; Y holds a large file that doesn't count.
insert into public.files (workspace_id, project_id, kind, name, content_type, size_bytes, state, uploaded_by)
  select '00000000-0000-4000-c000-0000000001f3', '00000000-0000-4000-d000-0000000001f4', 'deliverable',
         'seed' || g, 'application/zip', s, st, '00000000-0000-4000-a000-00000000010f'
    from (values (1, 4194304 * 20, 'stored'), (2, 4194304 * 20, 'storing'),
                 (3, 200000000 - 10 - 4194304 * 40, 'deleting')) v(g, s, st);
insert into public.files (workspace_id, project_id, kind, name, content_type, size_bytes, state, uploaded_by)
values ('00000000-0000-4000-c000-0000000001f2', '00000000-0000-4000-d000-0000000001f2', 'deliverable',
        'other', 'application/zip', 199999999, 'stored', '00000000-0000-4000-a000-00000000010b');
select is((select sum(size_bytes) from public.files where workspace_id = '00000000-0000-4000-c000-0000000001f3'),
  199999990::numeric, 'the seed leaves Z 10 bytes under the quota');
set local role authenticated;
select pg_temp.as_user('00000000-0000-4000-a000-00000000010f');
select throws_ok($$ select public.add_file('00000000-0000-4000-d000-0000000001f4', 'x.txt', 11, 'text/plain') $$,
  'P0001', 'quota_exceeded', 'add_file refuses a file that would take the workspace one byte over 200 MB');
select pg_temp.as_user('00000000-0000-4000-a000-000000000110');
select throws_ok($$ select public.add_file('00000000-0000-4000-d000-0000000001f4', 'x.txt', 11, 'text/plain') $$,
  'P0001', 'quota_exceeded', 'the quota is the workspace''s: its client is refused too');
select lives_ok($$ select public.add_file('00000000-0000-4000-d000-0000000001f4', 'x.txt', 10, 'text/plain') $$,
  'add_file accepts a file that fills the quota exactly');
select pg_temp.as_user('00000000-0000-4000-a000-00000000010f');
select throws_ok($$ select public.add_file('00000000-0000-4000-d000-0000000001f4', 'x.txt', 1, 'text/plain') $$,
  'P0001', 'quota_exceeded', 'a full workspace refuses even one byte');
select lives_ok($$ select public.add_file('00000000-0000-4000-d000-0000000001f4', 'empty.txt', 0, 'text/plain') $$,
  'a full workspace still takes an empty file');
select pg_temp.as_user('00000000-0000-4000-a000-00000000010b');
select lives_ok($$ select public.add_file('00000000-0000-4000-d000-0000000001f2', 'x.txt', 1, 'text/plain') $$,
  'another workspace''s files don''t count: Y takes its 200,000,000th byte');
select throws_ok($$ select public.add_file('00000000-0000-4000-d000-0000000001f2', 'x.txt', 1, 'text/plain') $$,
  'P0001', 'quota_exceeded', 'and then refuses the next');
reset role;
select is((select count(*)::int from private.file_uploads where user_id = '00000000-0000-4000-a000-00000000010f'), 1,
  'a refused upload isn''t counted toward the hourly limit (F: one accepted, two refused)');

-- 35-41. 30 uploads an hour per account, from a log that survives deletes and spans workspaces.
-- D made 29 uploads in the last hour and 5 more over an hour ago.
insert into private.file_uploads (user_id, created_at)
  select '00000000-0000-4000-a000-00000000010d', now() - interval '59 minutes' from generate_series(1, 29);
insert into private.file_uploads (user_id, created_at)
  select '00000000-0000-4000-a000-00000000010d', now() - interval '61 minutes' from generate_series(1, 5);
set local role authenticated;
select pg_temp.as_user('00000000-0000-4000-a000-00000000010d');
select lives_ok($$ select public.add_file('00000000-0000-4000-d000-0000000001f1', 'x.txt', 1, 'text/plain') $$,
  'the 30th upload in an hour is accepted (uploads over an hour old don''t count)');
select throws_ok($$ select public.add_file('00000000-0000-4000-d000-0000000001f1', 'x.txt', 1, 'text/plain') $$,
  'P0001', 'upload_rate_limited', 'the 31st is refused');
select throws_ok($$ select public.add_file('00000000-0000-4000-d000-0000000001f2', 'x.txt', 0, 'text/plain') $$,
  'P0001', 'upload_rate_limited', 'the limit is the account''s: it applies in another workspace too (Y is full, so an empty file)');
reset role;
select is((select count(*)::int from private.file_uploads where user_id = '00000000-0000-4000-a000-00000000010d'), 30,
  'the log holds D''s 30 uploads of the last hour; add_file deleted the older ones');
select is((select count(*)::int from public.files where uploaded_by = '00000000-0000-4000-a000-00000000010d'), 1,
  'a refused call adds no file row');
delete from public.files where uploaded_by = '00000000-0000-4000-a000-00000000010d';
set local role authenticated;
select pg_temp.as_user('00000000-0000-4000-a000-00000000010d');
select throws_ok($$ select public.add_file('00000000-0000-4000-d000-0000000001f1', 'x.txt', 1, 'text/plain') $$,
  'P0001', 'upload_rate_limited', 'deleting files frees no room in the hourly limit');
-- Membership is decided before any limit.
select throws_ok($$ select public.add_file('00000000-0000-4000-d000-0000000001f4', 'x.txt', 1, 'text/plain') $$,
  '42501', 'not_allowed', 'D, not a member of Z, gets not_allowed before any limit');

-- 42-47. The log: private, closed to the API roles, written only by add_file.
reset role;
select has_table('private', 'file_uploads', 'private.file_uploads exists');
select columns_are('private', 'file_uploads', array['id', 'user_id', 'created_at'],
  'private.file_uploads has exactly id, user_id and created_at');
select ok((select relrowsecurity from pg_class where oid = 'private.file_uploads'::regclass),
  'private.file_uploads has row level security on');
select ok(not has_table_privilege('authenticated', 'private.file_uploads', 'select,insert,update,delete')
          and not has_table_privilege('anon', 'private.file_uploads', 'select,insert,update,delete'),
  'anon and authenticated have no privileges on private.file_uploads');
select is((select count(*)::int from private.file_uploads where user_id = '00000000-0000-4000-a000-00000000010a'), 19,
  'A''s 19 accepted uploads are logged; the 16 refusals are not');
select is((select count(*)::int from private.file_uploads where user_id = '00000000-0000-4000-a000-00000000010c'), 2,
  'C''s two accepted uploads are logged; the three over the cap are not');

select * from finish();
rollback;
