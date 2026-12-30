-- Issue #60, ADR 0036: the first storage slice. The private deliverables bucket with no Storage
-- policies, public.files (states, generated object_path, foreign keys), its grants and select
-- policy, add_file (refusals by exact error key, kind from the role, the text rule on the name)
-- and finish_upload (only the uploader, only from storing, only once an object of exactly
-- size_bytes is at the row's path in this bucket). Race cases are in scripts/ci/db-race-check.sh.
-- Covers: public.files, storage.buckets (deliverables)
begin;
select plan(54);

-- Users: A owns X, C is a client of X, R was a client of X and was removed, B owns Y, E belongs to
-- nothing. X has an active project P and an archived project Q; Y has project PY.
insert into auth.users (id, email, email_confirmed_at) values
  ('00000000-0000-4000-a000-00000000000a', 'a@example.test', now()),
  ('00000000-0000-4000-a000-00000000000b', 'b@example.test', now()),
  ('00000000-0000-4000-a000-00000000000c', 'c@example.test', now()),
  ('00000000-0000-4000-a000-00000000000e', 'e@example.test', now()),
  ('00000000-0000-4000-a000-000000000012', 'r@example.test', now());
insert into public.workspaces (id, name, created_by) values
  ('00000000-0000-4000-c000-0000000000f1', 'X', '00000000-0000-4000-a000-00000000000a'),
  ('00000000-0000-4000-c000-0000000000f2', 'Y', '00000000-0000-4000-a000-00000000000b');
insert into public.workspace_members (workspace_id, user_id, role) values
  ('00000000-0000-4000-c000-0000000000f1', '00000000-0000-4000-a000-00000000000a', 'owner'),
  ('00000000-0000-4000-c000-0000000000f1', '00000000-0000-4000-a000-00000000000c', 'client'),
  ('00000000-0000-4000-c000-0000000000f1', '00000000-0000-4000-a000-000000000012', 'client'),
  ('00000000-0000-4000-c000-0000000000f2', '00000000-0000-4000-a000-00000000000b', 'owner');
delete from public.workspace_members
 where workspace_id = '00000000-0000-4000-c000-0000000000f1' and user_id = '00000000-0000-4000-a000-000000000012';
insert into public.projects (id, workspace_id, name, status) values
  ('00000000-0000-4000-d000-0000000000f1', '00000000-0000-4000-c000-0000000000f1', 'P', 'active'),
  ('00000000-0000-4000-d000-0000000000f3', '00000000-0000-4000-c000-0000000000f1', 'Q', 'archived'),
  ('00000000-0000-4000-d000-0000000000f2', '00000000-0000-4000-c000-0000000000f2', 'PY', 'active');

-- Ids and paths made during the test, readable as authenticated.
create temp table ids (name text primary key, id uuid, path text);
grant select, insert on ids to authenticated;

create function pg_temp.as_user(p_uid text) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated', 'aal', 'aal2')::text, true);
$$;
grant execute on function pg_temp.as_user(text) to authenticated;

-- 1-4. The bucket: private, capped at 4 MiB, made by the migration; Storage has no policy that any
-- login can use, so no one but the server (secret key) reads or writes it (ADR 0036 decision 1).
select results_eq(
  $$ select b.name, b.public, b.file_size_limit from storage.buckets b where b.id = 'deliverables' $$,
  $$ values ('deliverables'::text, false, 4194304::bigint) $$,
  'the deliverables bucket exists, private, with a 4 MiB file size limit');
select is_empty(
  $$ select tablename || ' ' || policyname from pg_policies
      where schemaname = 'storage' and roles && array['public', 'anon', 'authenticated']::name[] $$,
  'no Storage table has a policy for anon, authenticated or public');
select ok((select relrowsecurity from pg_class where oid = 'storage.objects'::regclass),
  'storage.objects has row level security on, so with no policy no login sees a row');
select ok((select relrowsecurity from pg_class where oid = 'storage.buckets'::regclass),
  'storage.buckets has row level security on');

-- 5-12. The table: columns, states, the generated path, foreign keys, the select policy, grants.
select has_table('public', 'files', 'public.files exists');
-- preview_of is #302's, pinned by 302_previews.
select set_eq(
  $$ select attname::text from pg_attribute where attrelid = 'public.files'::regclass and attnum > 0
        and not attisdropped and attname <> 'preview_of' $$,
  array['id', 'workspace_id', 'project_id', 'kind', 'name', 'content_type', 'size_bytes', 'state',
        'uploaded_by', 'created_at', 'object_path'],
  'public.files has exactly the expected columns');
select is(
  (select pg_get_expr(d.adbin, d.adrelid) from pg_attrdef d join pg_attribute a
      on a.attrelid = d.adrelid and a.attnum = d.adnum
    where d.adrelid = 'public.files'::regclass and a.attname = 'object_path' and a.attgenerated = 's'),
  '(((((workspace_id)::text || ''/''::text) || (project_id)::text) || ''/''::text) || (id)::text)',
  'object_path is a stored generated column: workspace_id/project_id/id (ADR 0036 decision 3)');
select results_eq(
  $$ select c.conname::text collate "default", pg_get_constraintdef(c.oid) from pg_constraint c
      where c.conrelid = 'public.files'::regclass and c.contype = 'f'
        and c.conname <> 'files_preview_of_fkey' order by 1 $$,
  $$ values
       ('files_project_id_workspace_id_fkey'::text,
        'FOREIGN KEY (project_id, workspace_id) REFERENCES projects(id, workspace_id) ON DELETE RESTRICT'),
       ('files_uploaded_by_fkey', 'FOREIGN KEY (uploaded_by) REFERENCES auth.users(id)'
          || case when (select c.confdeltype from pg_constraint c where c.conname = 'files_uploaded_by_fkey'
                          and c.conrelid = 'public.files'::regclass) = 'n' then ' ON DELETE SET NULL' else '' end) $$,
  'files reference their project and workspace (restrict) and their uploader (no on delete action; since #115 on delete set null)');
select results_eq(
  $$ select p.polname::text collate "default", p.polcmd::text collate "default", p.polpermissive,
            array_to_string(array(select r::regrole::text from unnest(p.polroles) r), ',') collate "default",
            pg_get_expr(p.polqual, p.polrelid) collate "default"
       from pg_policy p where p.polrelid = 'public.files'::regclass and p.polpermissive order by 1 $$,
  $$ values ('files_select_member'::text, 'r'::text, true, 'authenticated'::text,
             '(workspace_id IN ( SELECT private.member_workspace_ids() AS member_workspace_ids))'::text) $$,
  'files has one policy: members of the workspace select its files, set-based');
select results_eq(
  $$ select r.rolname::text collate "default", string_agg(p.priv, ',' order by p.priv)
       from (values ('anon'), ('authenticated')) r (rolname)
       cross join (values ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE'), ('TRUNCATE'),
                          ('REFERENCES'), ('TRIGGER')) p (priv)
      where has_table_privilege(r.rolname, 'public.files', p.priv)
      group by r.rolname order by 1 $$,
  $$ values ('authenticated'::text, 'SELECT'::text) $$,
  'authenticated may only select files; anon has nothing (writes go through add_file, ADR 0006)');
select results_eq(
  $$ select p.oid::regprocedure::text collate "default", p.prosecdef, p.proconfig = array['search_path=""'],
            has_function_privilege('anon', p.oid, 'execute'),
            has_function_privilege('authenticated', p.oid, 'execute')
       from pg_proc p
      where p.oid in ('public.add_file(uuid,text,bigint,text)'::regprocedure,
                      'public.finish_upload(uuid)'::regprocedure)
      order by 1 $$,
  $$ values ('add_file(uuid,text,bigint,text)'::text, true, true, false, true),
            ('finish_upload(uuid)', true, true, false, true) $$,
  'add_file and finish_upload: security definer, empty search_path, authenticated only');
select results_eq(
  -- #302 adds two kinds for pictures and its own files_picture_* checks, pinned by 302_previews.
  $$ select regexp_replace(pg_get_constraintdef(c.oid), ', ''(preview|small)''::text', '', 'g') from pg_constraint c
      where c.conrelid = 'public.files'::regclass and c.contype = 'c' and c.conname not like 'files\_picture%' order by 1 $$,
  $$ values ('CHECK ((content_type ~ ''^[!-~]+$''::text))'::text),
            ('CHECK ((kind = ANY (ARRAY[''deliverable''::text, ''upload''::text])))'),
            ('CHECK ((size_bytes >= 0))'),
            ('CHECK ((state = ANY (ARRAY[''storing''::text, ''stored''::text, ''deleting''::text])))'),
            ('CHECK (private.valid_text(content_type, 1, 255, false))'),
            ('CHECK (private.valid_text(name, 1, 255, false))') $$,
  'files: kind and state from fixed lists, size at least 0, the text rule on name and content_type, content_type printable ASCII');

-- 13-20. add_file: an owner's file is a deliverable, a client's an upload; the row starts storing,
-- the uploader is the caller, and the returned path is the row's object_path.
set local role authenticated;
select pg_temp.as_user('00000000-0000-4000-a000-00000000000a');
insert into ids select 'a1', f.file_id, f.object_path
  from public.add_file('00000000-0000-4000-d000-0000000000f1', 'brief.pdf', 1234, 'application/pdf') f;
select pg_temp.as_user('00000000-0000-4000-a000-00000000000c');
insert into ids select 'c1', f.file_id, f.object_path
  from public.add_file('00000000-0000-4000-d000-0000000000f1', 'notes.txt', 5, 'text/plain') f;
reset role;

select results_eq(
  $$ select f.kind, f.name, f.content_type, f.size_bytes, f.state, f.uploaded_by::text
       from public.files f join ids i on i.id = f.id where i.name = 'a1' $$,
  $$ values ('deliverable'::text, 'brief.pdf'::text, 'application/pdf'::text, 1234::bigint, 'storing'::text,
             '00000000-0000-4000-a000-00000000000a'::text) $$,
  'an owner''s add_file makes a storing deliverable uploaded by them');
select results_eq(
  $$ select f.kind, f.state, f.uploaded_by::text from public.files f join ids i on i.id = f.id where i.name = 'c1' $$,
  $$ values ('upload'::text, 'storing'::text, '00000000-0000-4000-a000-00000000000c'::text) $$,
  'a client''s add_file makes a storing upload uploaded by them');
select is((select i.path from ids i where i.name = 'a1'),
  '00000000-0000-4000-c000-0000000000f1/00000000-0000-4000-d000-0000000000f1/' || (select i.id from ids i where i.name = 'a1'),
  'add_file returns workspace/project/file id as the path');
select is_empty(
  $$ select 1 from ids i join public.files f on f.id = i.id where f.object_path <> i.path $$,
  'the returned path is the row''s object_path');
select is((select f.workspace_id::text from public.files f join ids i on i.id = f.id where i.name = 'a1'),
  '00000000-0000-4000-c000-0000000000f1', 'the workspace comes from the project, not the caller');
select throws_ok(
  $$ update public.files set object_path = 'elsewhere' where name = 'brief.pdf' $$,
  '428C9', null, 'object_path can''t be written, even by the table owner');

set local role authenticated;
select pg_temp.as_user('00000000-0000-4000-a000-00000000000a');
select throws_ok($$ insert into public.files (workspace_id, project_id, kind, name, content_type, size_bytes, uploaded_by)
                    values ('00000000-0000-4000-c000-0000000000f1', '00000000-0000-4000-d000-0000000000f1',
                            'deliverable', 'x', 'text/plain', 1, '00000000-0000-4000-a000-00000000000a') $$,
  '42501', null, 'authenticated can''t insert a file row directly');
select throws_ok($$ update public.files set state = 'stored' $$, '42501', null,
  'authenticated can''t update a file row directly');

-- 21-29. add_file refusals, by exact error key.
select pg_temp.as_user('00000000-0000-4000-a000-00000000000e');
select throws_ok($$ select public.add_file('00000000-0000-4000-d000-0000000000f1', 'x.txt', 1, 'text/plain') $$,
  '42501', 'not_allowed', 'add_file refuses someone in no workspace');
select pg_temp.as_user('00000000-0000-4000-a000-00000000000b');
select throws_ok($$ select public.add_file('00000000-0000-4000-d000-0000000000f1', 'x.txt', 1, 'text/plain') $$,
  '42501', 'not_allowed', 'add_file refuses another workspace''s owner');
select pg_temp.as_user('00000000-0000-4000-a000-00000000000a');
select throws_ok($$ select public.add_file('00000000-0000-4000-d000-0000000000f2', 'x.txt', 1, 'text/plain') $$,
  '42501', 'not_allowed', 'add_file refuses an owner uploading into another workspace''s project');
select throws_ok($$ select public.add_file('00000000-0000-4000-d000-0000000000f3', 'x.txt', 1, 'text/plain') $$,
  'P0001', 'project_archived', 'add_file refuses an archived project');
select throws_ok($$ select public.add_file('00000000-0000-4000-d000-0000000000ff', 'x.txt', 1, 'text/plain') $$,
  '42501', 'not_allowed', 'add_file refuses a project that doesn''t exist, with the outsider''s answer');
select throws_ok($$ select public.add_file(null, 'x.txt', 1, 'text/plain') $$,
  '42501', 'not_allowed', 'add_file refuses a null project');
select pg_temp.as_user('00000000-0000-4000-a000-000000000012');
select throws_ok($$ select public.add_file('00000000-0000-4000-d000-0000000000f1', 'x.txt', 1, 'text/plain') $$,
  '42501', 'not_allowed', 'add_file refuses a removed member');
select set_config('request.jwt.claims', '{"role":"authenticated"}', true);
select throws_ok($$ select public.add_file('00000000-0000-4000-d000-0000000000f1', 'x.txt', 1, 'text/plain') $$,
  '42501', 'not_allowed', 'add_file refuses a call with no user');
reset role;
set local role anon;
select throws_ok($$ select public.add_file('00000000-0000-4000-d000-0000000000f1', 'x.txt', 1, 'text/plain') $$,
  '42501', null, 'anon can''t call add_file');
reset role;

-- 30-34. The text rule on the name and the type, and the size, are checked in the row.
set local role authenticated;
select pg_temp.as_user('00000000-0000-4000-a000-00000000000a');
select throws_ok($$ select public.add_file('00000000-0000-4000-d000-0000000000f1', E'invoice‮fdp.exe', 1, 'text/plain') $$,
  '23514', 'new row for relation "files" violates check constraint "files_name_text"',
  'add_file refuses a name with a bidi control (the text rule)');
select throws_ok($$ select public.add_file('00000000-0000-4000-d000-0000000000f1', '', 1, 'text/plain') $$,
  '23514', 'new row for relation "files" violates check constraint "files_name_text"',
  'add_file refuses an empty name');
-- Since #61, add_file refuses any type off ADR 0034's list first (130_upload_limits), so the row's
-- own checks on the type are pinned by direct inserts: they stay as a second layer.
reset role;
select throws_ok($$ insert into public.files (workspace_id, project_id, kind, name, content_type, size_bytes, uploaded_by)
    values ('00000000-0000-4000-c000-0000000000f1', '00000000-0000-4000-d000-0000000000f1', 'upload', 'x.txt',
            E'text/plain\n', 1, '00000000-0000-4000-a000-00000000000a') $$,
  '23514', null,
  'the row refuses a type with a control character (both the text rule and the ASCII check refuse it)');
select throws_ok($$ insert into public.files (workspace_id, project_id, kind, name, content_type, size_bytes, uploaded_by)
    values ('00000000-0000-4000-c000-0000000000f1', '00000000-0000-4000-d000-0000000000f1', 'upload', 'x.txt',
            E'text/\u4E2D', 1, '00000000-0000-4000-a000-00000000000a') $$,
  '23514', 'new row for relation "files" violates check constraint "files_content_type_ascii"',
  'the row refuses a type outside printable ASCII (it becomes a header)');
set local role authenticated;
select pg_temp.as_user('00000000-0000-4000-a000-00000000000a');
select throws_ok($$ select public.add_file('00000000-0000-4000-d000-0000000000f1', 'x.txt', -1, 'text/plain') $$,
  '23514', 'new row for relation "files" violates check constraint "files_size_bytes_check"',
  'add_file refuses a negative size');

-- 35-38. Who sees which rows (RLS select, set-based through member_workspace_ids).
select pg_temp.as_user('00000000-0000-4000-a000-00000000000a');
select is((select count(*)::int from public.files), 2, 'the owner of X sees both of X''s files');
select pg_temp.as_user('00000000-0000-4000-a000-00000000000c');
select is((select count(*)::int from public.files), 2, 'a client of X sees both of X''s files');
select pg_temp.as_user('00000000-0000-4000-a000-00000000000b');
select is((select count(*)::int from public.files), 0, 'another workspace''s owner sees none');
select pg_temp.as_user('00000000-0000-4000-a000-000000000012');
select is((select count(*)::int from public.files), 0, 'a removed member sees none');

-- 39-47. finish_upload records a fact only the server can make true: an object of exactly
-- size_bytes at the row's path in the deliverables bucket. Every refusal leaves the row storing.
select pg_temp.as_user('00000000-0000-4000-a000-00000000000a');
select throws_ok($$ select public.finish_upload((select id from ids where name = 'a1')) $$,
  'P0001', 'upload_incomplete', 'finish_upload refuses while no object is at the path');
reset role;
-- An object at the right name in another bucket, and one of another size in this one, don't count.
insert into storage.buckets (id, name, public) values ('zz-other', 'zz-other', false);
insert into storage.objects (bucket_id, name, metadata)
  select 'zz-other', i.path, jsonb_build_object('size', 1234) from ids i where i.name = 'a1';
set local role authenticated;
select pg_temp.as_user('00000000-0000-4000-a000-00000000000a');
select throws_ok($$ select public.finish_upload((select id from ids where name = 'a1')) $$,
  'P0001', 'upload_incomplete', 'finish_upload ignores an object in another bucket');
reset role;
insert into storage.objects (bucket_id, name, metadata)
  select 'deliverables', i.path, jsonb_build_object('size', 1233) from ids i where i.name = 'a1';
set local role authenticated;
select pg_temp.as_user('00000000-0000-4000-a000-00000000000a');
select throws_ok($$ select public.finish_upload((select id from ids where name = 'a1')) $$,
  'P0001', 'upload_incomplete', 'finish_upload refuses an object of another size');
reset role;
update storage.objects o set metadata = jsonb_build_object('size', 1234)
  from ids i where i.name = 'a1' and o.bucket_id = 'deliverables' and o.name = i.path;
set local role authenticated;
select pg_temp.as_user('00000000-0000-4000-a000-00000000000c');
select throws_ok($$ select public.finish_upload((select id from ids where name = 'a1')) $$,
  '42501', 'not_allowed', 'finish_upload refuses anyone but the uploader, even a member');
select pg_temp.as_user('00000000-0000-4000-a000-00000000000a');
select throws_ok($$ select public.finish_upload('00000000-0000-4000-f000-0000000000ff') $$,
  '42501', 'not_allowed', 'finish_upload refuses a file that doesn''t exist');
select is((select state from public.files f join ids i on i.id = f.id where i.name = 'a1'), 'storing',
  'every refusal left the row storing');
select lives_ok($$ select public.finish_upload((select id from ids where name = 'a1')) $$,
  'finish_upload by the uploader, with the object in place, succeeds');
select is((select state from public.files f join ids i on i.id = f.id where i.name = 'a1'), 'stored',
  'the row is stored');
select throws_ok($$ select public.finish_upload((select id from ids where name = 'a1')) $$,
  'P0001', 'upload_not_storing', 'finish_upload refuses a row that is no longer storing');
reset role;

-- 48-49. A finished upload stands when its uploader is removed or the project archived later
-- (authorized once, at add_file): finish_upload checks no membership and no project status.
insert into storage.objects (bucket_id, name, metadata)
  select 'deliverables', i.path, jsonb_build_object('size', 5) from ids i where i.name = 'c1';
delete from public.workspace_members
 where workspace_id = '00000000-0000-4000-c000-0000000000f1' and user_id = '00000000-0000-4000-a000-00000000000c';
update public.projects set status = 'archived' where id = '00000000-0000-4000-d000-0000000000f1';
set local role authenticated;
select pg_temp.as_user('00000000-0000-4000-a000-00000000000c');
select lives_ok($$ select public.finish_upload((select id from ids where name = 'c1')) $$,
  'finish_upload completes an upload whose uploader was removed and whose project was archived since add_file');
reset role;
select is((select state from public.files f join ids i on i.id = f.id where i.name = 'c1'), 'stored',
  'that row is stored');

-- 50-52. No row can vanish while its object stays: an account with files can't be deleted (before
-- #115, ADR 0052) or, since then, is deleted but leaves every file row with uploaded_by null; a
-- project with files can't be deleted (ADR 0036 decision 5, and the composite foreign key).
create temp table files_before as select count(*)::int as n from public.files;
select case when (select not a.attnotnull from pg_attribute a
                   where a.attrelid = 'public.files'::regclass and a.attname = 'uploaded_by')
            then lives_ok($$ delete from auth.users where id = '00000000-0000-4000-a000-00000000000c' $$,
                   'an account with files can be deleted (the file rows stay, uploaded_by null)')
            else throws_ok($$ delete from auth.users where id = '00000000-0000-4000-a000-00000000000c' $$,
                   '23503', 'update or delete on table "users" violates foreign key constraint "files_uploaded_by_fkey" on table "files"',
                   'an account with files can''t be deleted (C created nothing else)')
       end;
select ok(
  (select count(*)::int from public.files) = (select n from files_before)
  and (select f.uploaded_by from public.files f join ids i on i.id = f.id where i.name = 'c1')
      is not distinct from
      case when (select not a.attnotnull from pg_attribute a
                  where a.attrelid = 'public.files'::regclass and a.attname = 'uploaded_by')
           then null else '00000000-0000-4000-a000-00000000000c'::uuid end,
  'no file row vanished, and C''s file has uploaded_by null once the column is nullable, else still C');
select throws_ok($$ delete from public.projects where id = '00000000-0000-4000-d000-0000000000f1' $$,
  '23503', null, 'a project with files can''t be deleted');

-- 53-54. A file whose uploader's account is gone (uploaded_by null, possible since #115) is nobody's
-- upload: finish_upload refuses every signed-in user, as it refuses everyone but the uploader.
-- Skipped while uploaded_by is NOT NULL (no such row can exist).
create temp table orphan (id uuid);
grant select on orphan to authenticated;
do $do$
declare v_id uuid;
begin
  if (select not a.attnotnull from pg_attribute a
       where a.attrelid = 'public.files'::regclass and a.attname = 'uploaded_by') then
    insert into public.files (workspace_id, project_id, kind, name, content_type, size_bytes, state, uploaded_by)
      values ('00000000-0000-4000-c000-0000000000f1', '00000000-0000-4000-d000-0000000000f1', 'upload',
              'orphan.txt', 'text/plain', 5, 'storing', null)
      returning id into v_id;
    insert into orphan values (v_id);
    insert into storage.objects (bucket_id, name, metadata)
      select 'deliverables', f.object_path, jsonb_build_object('size', 5)
        from public.files f join orphan o on o.id = f.id;
  end if;
end
$do$;
set local role authenticated;
select pg_temp.as_user('00000000-0000-4000-a000-00000000000a');
select case when (select not a.attnotnull from pg_attribute a
                   where a.attrelid = 'public.files'::regclass and a.attname = 'uploaded_by')
            then throws_ok($$ select public.finish_upload((select id from orphan)) $$,
                   '42501', 'not_allowed', 'finish_upload refuses a file with no uploader, even the owner')
            else skip('uploaded_by is NOT NULL: no file without an uploader can exist', 1)
       end;
select pg_temp.as_user('00000000-0000-4000-a000-00000000000e');
select case when (select not a.attnotnull from pg_attribute a
                   where a.attrelid = 'public.files'::regclass and a.attname = 'uploaded_by')
            then throws_ok($$ select public.finish_upload((select id from orphan)) $$,
                   '42501', 'not_allowed', 'finish_upload refuses a file with no uploader, a user in no workspace')
            else skip('uploaded_by is NOT NULL: no file without an uploader can exist', 1)
       end;
reset role;

select * from finish();
rollback;
