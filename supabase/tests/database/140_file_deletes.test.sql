-- Issue #62, ADR 0036 decision 5: deleting a file, authorized once. start_delete (the uploader
-- while still a member, or an owner of the workspace) moves the row to deleting and returns its
-- path; a storing row only once its 15-minute store lease has passed. finish_delete deletes a
-- deleting row once no object is at its path, and checks no membership: it records a fact only the
-- server can make true. Race cases are in supabase/tests/race/062_file_deletes.sh. Locked (ADR 0049): merged before the code, moved unchanged.
begin;
select plan(33);

-- Users: A owns X, C and D are clients of X, R was a client of X and was removed, B owns Y, E
-- belongs to nothing. X has an active project P and an archived project Q; Y has project PY.
insert into auth.users (id, email, email_confirmed_at) values
  ('00000000-0000-4000-a000-00000000020a', 'a@example.test', now()),
  ('00000000-0000-4000-a000-00000000020b', 'b@example.test', now()),
  ('00000000-0000-4000-a000-00000000020c', 'c@example.test', now()),
  ('00000000-0000-4000-a000-00000000020d', 'd@example.test', now()),
  ('00000000-0000-4000-a000-00000000020e', 'e@example.test', now()),
  ('00000000-0000-4000-a000-000000000212', 'r@example.test', now());
insert into public.workspaces (id, name, created_by) values
  ('00000000-0000-4000-c000-0000000002f1', 'X', '00000000-0000-4000-a000-00000000020a'),
  ('00000000-0000-4000-c000-0000000002f2', 'Y', '00000000-0000-4000-a000-00000000020b');
insert into public.workspace_members (workspace_id, user_id, role) values
  ('00000000-0000-4000-c000-0000000002f1', '00000000-0000-4000-a000-00000000020a', 'owner'),
  ('00000000-0000-4000-c000-0000000002f1', '00000000-0000-4000-a000-00000000020c', 'client'),
  ('00000000-0000-4000-c000-0000000002f1', '00000000-0000-4000-a000-00000000020d', 'client'),
  ('00000000-0000-4000-c000-0000000002f1', '00000000-0000-4000-a000-000000000212', 'client'),
  ('00000000-0000-4000-c000-0000000002f2', '00000000-0000-4000-a000-00000000020b', 'owner');
insert into public.projects (id, workspace_id, name, status) values
  ('00000000-0000-4000-d000-0000000002f1', '00000000-0000-4000-c000-0000000002f1', 'P', 'active'),
  ('00000000-0000-4000-d000-0000000002f3', '00000000-0000-4000-c000-0000000002f1', 'Q', 'archived'),
  ('00000000-0000-4000-d000-0000000002f2', '00000000-0000-4000-c000-0000000002f2', 'PY', 'active');

-- Files, by name: a (A's, stored), c (C's, stored), d (D's, stored), r (R's, stored), s (C's,
-- storing, just now), s2 (C's, storing, 16 minutes ago), q (A's, stored, archived project Q), y
-- (B's, stored, in Y). The project's status at upload time doesn't matter here.
create temp table f (name text primary key, id uuid, path text);
grant select on f to authenticated;
with ins as (
  insert into public.files (workspace_id, project_id, kind, name, content_type, size_bytes, state, uploaded_by, created_at)
  values
    ('00000000-0000-4000-c000-0000000002f1', '00000000-0000-4000-d000-0000000002f1', 'deliverable', 'a', 'text/plain', 1, 'stored', '00000000-0000-4000-a000-00000000020a', now()),
    ('00000000-0000-4000-c000-0000000002f1', '00000000-0000-4000-d000-0000000002f1', 'upload', 'c', 'text/plain', 1, 'stored', '00000000-0000-4000-a000-00000000020c', now()),
    ('00000000-0000-4000-c000-0000000002f1', '00000000-0000-4000-d000-0000000002f1', 'upload', 'd', 'text/plain', 1, 'stored', '00000000-0000-4000-a000-00000000020d', now()),
    ('00000000-0000-4000-c000-0000000002f1', '00000000-0000-4000-d000-0000000002f1', 'upload', 'r', 'text/plain', 1, 'stored', '00000000-0000-4000-a000-000000000212', now()),
    ('00000000-0000-4000-c000-0000000002f1', '00000000-0000-4000-d000-0000000002f1', 'upload', 's', 'text/plain', 1, 'storing', '00000000-0000-4000-a000-00000000020c', now()),
    ('00000000-0000-4000-c000-0000000002f1', '00000000-0000-4000-d000-0000000002f1', 'upload', 's2', 'text/plain', 1, 'storing', '00000000-0000-4000-a000-00000000020c', now() - interval '16 minutes'),
    ('00000000-0000-4000-c000-0000000002f1', '00000000-0000-4000-d000-0000000002f3', 'deliverable', 'q', 'text/plain', 1, 'stored', '00000000-0000-4000-a000-00000000020a', now()),
    ('00000000-0000-4000-c000-0000000002f2', '00000000-0000-4000-d000-0000000002f2', 'deliverable', 'y', 'text/plain', 1, 'stored', '00000000-0000-4000-a000-00000000020b', now())
  returning name, id, object_path)
insert into f select * from ins;
-- R is removed after uploading.
delete from public.workspace_members
 where workspace_id = '00000000-0000-4000-c000-0000000002f1' and user_id = '00000000-0000-4000-a000-000000000212';

create function pg_temp.as_user(p_uid text) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated', 'aal', 'aal2')::text, true);
$$;
grant execute on function pg_temp.as_user(text) to authenticated;
create function pg_temp.state(p_name text) returns text language sql as $$
  select coalesce((select fi.state from public.files fi join f on f.id = fi.id where f.name = p_name), 'gone');
$$;

-- 1-2. Both functions: security definer, empty search_path, authenticated only; no delete policy.
select results_eq(
  $$ select p.oid::regprocedure::text collate "default", p.prosecdef, p.proconfig = array['search_path=""'],
            has_function_privilege('anon', p.oid, 'execute'),
            has_function_privilege('authenticated', p.oid, 'execute')
       from pg_proc p
      where p.oid in ('public.start_delete(uuid)'::regprocedure, 'public.finish_delete(uuid)'::regprocedure)
      order by 1 $$,
  $$ values ('finish_delete(uuid)'::text, true, true, false, true),
            ('start_delete(uuid)', true, true, false, true) $$,
  'start_delete and finish_delete: security definer, empty search_path, authenticated only');
select ok(not has_table_privilege('authenticated', 'public.files', 'delete')
          and not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'files' and cmd in ('DELETE', 'ALL') and permissive = 'PERMISSIVE'),
  'files still has no delete grant and no delete policy: deletes go through the two functions');

-- 3-11. Who may start a delete: refusals by exact key, each leaving the row as it was.
set local role authenticated;
select pg_temp.as_user('00000000-0000-4000-a000-00000000020c');
select throws_ok($$ select public.start_delete((select id from f where name = 'd')) $$,
  '42501', 'not_allowed', 'a client can''t delete another client''s file');
select throws_ok($$ select public.start_delete((select id from f where name = 'a')) $$,
  '42501', 'not_allowed', 'a client can''t delete the owner''s file');
select throws_ok($$ select public.start_delete((select id from f where name = 'y')) $$,
  '42501', 'not_allowed', 'a client can''t delete another workspace''s file');
select pg_temp.as_user('00000000-0000-4000-a000-00000000020b');
select throws_ok($$ select public.start_delete((select id from f where name = 'a')) $$,
  '42501', 'not_allowed', 'another workspace''s owner can''t delete the file');
select pg_temp.as_user('00000000-0000-4000-a000-00000000020e');
select throws_ok($$ select public.start_delete((select id from f where name = 'a')) $$,
  '42501', 'not_allowed', 'someone in no workspace can''t delete the file');
select pg_temp.as_user('00000000-0000-4000-a000-000000000212');
select throws_ok($$ select public.start_delete((select id from f where name = 'r')) $$,
  '42501', 'not_allowed', 'a removed member can''t delete their own file');
select pg_temp.as_user('00000000-0000-4000-a000-00000000020a');
select throws_ok($$ select public.start_delete('00000000-0000-4000-f000-0000000002ff') $$,
  '42501', 'not_allowed', 'a file that doesn''t exist gets not_allowed');
select throws_ok($$ select public.start_delete(null) $$,
  '42501', 'not_allowed', 'a null id gets not_allowed');
reset role;
select is(
  (select array_agg(pg_temp.state(name) order by name) from f),
  array['stored', 'stored', 'stored', 'stored', 'stored', 'storing', 'storing', 'stored'],
  'every refusal left every row as it was');

-- 12-13. A storing row is protected until its store lease (15 minutes) has passed.
set local role authenticated;
select pg_temp.as_user('00000000-0000-4000-a000-00000000020c');
select throws_ok($$ select public.start_delete((select id from f where name = 's')) $$,
  'P0001', 'upload_in_progress', 'the uploader can''t delete a file still uploading');
select pg_temp.as_user('00000000-0000-4000-a000-00000000020a');
select throws_ok($$ select public.start_delete((select id from f where name = 's')) $$,
  'P0001', 'upload_in_progress', 'nor can an owner');

-- 14-21. Allowed starts: the row becomes deleting and its path comes back.
select pg_temp.as_user('00000000-0000-4000-a000-00000000020c');
select is(public.start_delete((select id from f where name = 'c')), (select path from f where name = 'c'),
  'a client starts deleting their own file and gets its path');
select is(public.start_delete((select id from f where name = 'c')), (select path from f where name = 'c'),
  'starting again (a retry) is accepted and gives the same path');
select lives_ok($$ select public.start_delete((select id from f where name = 's2')) $$,
  'the uploader may delete a storing row once its lease has passed');
select pg_temp.as_user('00000000-0000-4000-a000-00000000020a');
select lives_ok($$ select public.start_delete((select id from f where name = 'd')) $$,
  'an owner deletes a client''s file');
select lives_ok($$ select public.start_delete((select id from f where name = 'r')) $$,
  'an owner deletes a removed member''s file');
select lives_ok($$ select public.start_delete((select id from f where name = 'q')) $$,
  'an owner deletes a file in an archived project (archiving freezes uploads, not deletes)');
reset role;
select is(
  (select array_agg(pg_temp.state(name) order by name) from f),
  array['stored', 'deleting', 'deleting', 'deleting', 'deleting', 'storing', 'deleting', 'stored'],
  'c, d, q, r and s2 are deleting; a, s and y are as they were');
-- The deleting rows still show to members (as "file missing") until finish_delete.
set local role authenticated;
select pg_temp.as_user('00000000-0000-4000-a000-00000000020d');
select is((select count(*)::int from public.files where state = 'deleting'), 5,
  'members still see the deleting rows');

-- 22-27. finish_delete deletes a deleting row only once its object is gone.
reset role;
insert into storage.objects (bucket_id, name, metadata)
  select 'deliverables', f.path, jsonb_build_object('size', 1) from f where f.name in ('c', 'a');
set local role authenticated;
select pg_temp.as_user('00000000-0000-4000-a000-00000000020c');
select throws_ok($$ select public.finish_delete((select id from f where name = 'c')) $$,
  'P0001', 'delete_incomplete', 'finish_delete refuses while the object is still at the path');
select pg_temp.as_user('00000000-0000-4000-a000-00000000020a');
select lives_ok($$ select public.finish_delete((select id from f where name = 'a')) $$,
  'finish_delete on a row no one started deleting returns and changes nothing (checked below)');
select lives_ok($$ select public.finish_delete('00000000-0000-4000-f000-0000000002ff') $$,
  'finish_delete on a file that doesn''t exist (or a delete already finished) returns, the same answer');
reset role;
-- Storage's own trigger refuses direct deletes unless this is set (the server removes through the API).
set local storage.allow_delete_query = 'true';
delete from storage.objects o using f where o.bucket_id = 'deliverables' and o.name = f.path and f.name = 'c';
set local role authenticated;
select pg_temp.as_user('00000000-0000-4000-a000-00000000020c');
select lives_ok($$ select public.finish_delete((select id from f where name = 'c')) $$,
  'with the object gone, finish_delete deletes the row');
reset role;
select is(pg_temp.state('c'), 'gone', 'C''s file row is gone');
select is(pg_temp.state('a'), 'stored', 'A''s file, which finish_delete left alone above, is still stored');

-- 28-31. finish_delete records a fact: it completes a delete authorized earlier, even when the
-- caller has since left, and a removed member can finish an owner's delete of their file.
delete from public.workspace_members
 where workspace_id = '00000000-0000-4000-c000-0000000002f1' and user_id = '00000000-0000-4000-a000-00000000020d';
set local role authenticated;
select pg_temp.as_user('00000000-0000-4000-a000-00000000020d');
select lives_ok($$ select public.finish_delete((select id from f where name = 'd')) $$,
  'finish_delete completes after the caller was removed (the delete was authorized at start_delete)');
select pg_temp.as_user('00000000-0000-4000-a000-00000000020a');
select lives_ok($$ select public.finish_delete((select id from f where name = 'q')) $$,
  'finish_delete completes in an archived project');
reset role;
select is((select array_agg(pg_temp.state(name) order by name) from f where name in ('d', 'q', 'r', 's2')),
  array['gone', 'gone', 'deleting', 'deleting'],
  'd and q are gone; r and s2 stay deleting until someone finishes them');
set local role anon;
select throws_ok($$ select public.finish_delete('00000000-0000-4000-f000-0000000002ff') $$,
  '42501', null, 'anon can''t call finish_delete');
reset role;

-- 32-33. A file whose uploader's account is gone (uploaded_by null, possible since #115, ADR 0052)
-- belongs to no member: a client can't start its delete (an owner still can). Skipped while
-- uploaded_by is NOT NULL (no such row can exist).
create temp table orphan (id uuid);
grant select on orphan to authenticated;
do $do$
declare v_id uuid;
begin
  if (select not a.attnotnull from pg_attribute a
       where a.attrelid = 'public.files'::regclass and a.attname = 'uploaded_by') then
    insert into public.files (workspace_id, project_id, kind, name, content_type, size_bytes, state, uploaded_by)
      values ('00000000-0000-4000-c000-0000000002f1', '00000000-0000-4000-d000-0000000002f1', 'upload',
              'orphan', 'text/plain', 1, 'stored', null)
      returning id into v_id;
    insert into orphan values (v_id);
  end if;
end
$do$;
set local role authenticated;
select pg_temp.as_user('00000000-0000-4000-a000-00000000020c');
select case when (select not a.attnotnull from pg_attribute a
                   where a.attrelid = 'public.files'::regclass and a.attname = 'uploaded_by')
            then throws_ok($$ select public.start_delete((select id from orphan)) $$,
                   '42501', 'not_allowed', 'a client can''t start the delete of a file with no uploader')
            else skip('uploaded_by is NOT NULL: no file without an uploader can exist', 1)
       end;
reset role;
select case when (select not a.attnotnull from pg_attribute a
                   where a.attrelid = 'public.files'::regclass and a.attname = 'uploaded_by')
            then is((select fi.state from public.files fi join orphan o on o.id = fi.id), 'stored',
                   'the refused delete left the file stored')
            else skip('uploaded_by is NOT NULL: no file without an uploader can exist', 1)
       end;

select * from finish();
rollback;
