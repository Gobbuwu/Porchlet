-- M7 issue #302, spec #299 D6, D7, D8, D21, ADR 0074: preview pictures and small copies. Who may add
-- one and on what, their limits, that they are never a deliverable, and that they are deleted before
-- their original. Race rows: supabase/tests/locked/race/302_previews.sh.
-- Covers: public.files
begin;
select plan(48);

-- A owns X; C is a client of X; B owns Y; E belongs to nothing. P is active in X, Q in X too.
insert into auth.users (id, email, email_confirmed_at) values
  ('00000000-0000-4000-a000-00000000302a', 'a302@example.test', now()),
  ('00000000-0000-4000-a000-00000000302b', 'b302@example.test', now()),
  ('00000000-0000-4000-a000-00000000302c', 'c302@example.test', now()),
  ('00000000-0000-4000-a000-00000000302e', 'e302@example.test', now());
insert into public.workspaces (id, name, created_by) values
  ('00000000-0000-4000-c000-0000000302f1', 'X', '00000000-0000-4000-a000-00000000302a'),
  ('00000000-0000-4000-c000-0000000302f2', 'Y', '00000000-0000-4000-a000-00000000302b');
insert into public.workspace_members (workspace_id, user_id, role) values
  ('00000000-0000-4000-c000-0000000302f1', '00000000-0000-4000-a000-00000000302a', 'owner'),
  ('00000000-0000-4000-c000-0000000302f1', '00000000-0000-4000-a000-00000000302c', 'client'),
  ('00000000-0000-4000-c000-0000000302f2', '00000000-0000-4000-a000-00000000302b', 'owner');
insert into public.projects (id, workspace_id, name) values
  ('00000000-0000-4000-d000-0000000302f1', '00000000-0000-4000-c000-0000000302f1', 'P'),
  ('00000000-0000-4000-d000-0000000302f3', '00000000-0000-4000-c000-0000000302f1', 'Q'),
  ('00000000-0000-4000-d000-0000000302f2', '00000000-0000-4000-c000-0000000302f2', 'PY');

-- d: a stored PDF deliverable; i: a stored image deliverable; s: still storing; u: the client's
-- upload; y: another workspace's deliverable.
insert into public.files (id, workspace_id, project_id, kind, name, content_type, size_bytes, state, uploaded_by) values
  ('00000000-0000-4000-f000-00000000302d', '00000000-0000-4000-c000-0000000302f1', '00000000-0000-4000-d000-0000000302f1',
   'deliverable', 'design.pdf', 'application/pdf', 1, 'stored', '00000000-0000-4000-a000-00000000302a'),
  ('00000000-0000-4000-f000-000000003021', '00000000-0000-4000-c000-0000000302f1', '00000000-0000-4000-d000-0000000302f1',
   'deliverable', 'shot.png', 'image/png', 1, 'stored', '00000000-0000-4000-a000-00000000302a'),
  ('00000000-0000-4000-f000-000000003022', '00000000-0000-4000-c000-0000000302f1', '00000000-0000-4000-d000-0000000302f1',
   'deliverable', 'slow.zip', 'application/zip', 1, 'storing', '00000000-0000-4000-a000-00000000302a'),
  ('00000000-0000-4000-f000-000000003023', '00000000-0000-4000-c000-0000000302f1', '00000000-0000-4000-d000-0000000302f1',
   'upload', 'brief.pdf', 'application/pdf', 1, 'stored', '00000000-0000-4000-a000-00000000302c'),
  ('00000000-0000-4000-f000-000000003024', '00000000-0000-4000-c000-0000000302f2', '00000000-0000-4000-d000-0000000302f2',
   'deliverable', 'y.pdf', 'application/pdf', 1, 'stored', '00000000-0000-4000-a000-00000000302b');

create function pg_temp.as_user(p_uid text) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated', 'aal', 'aal2')::text, true);
$$;
-- add_file for a picture of the file whose id ends in p_of, in project P.
create function pg_temp.picture(p_of text, p_picture text, p_type text default 'image/webp', p_size bigint default 10)
returns uuid language plpgsql as $$
begin
  -- plpgsql, so the file fails test by test, not as a whole, while the function doesn't exist.
  return (select f.file_id from public.add_file('00000000-0000-4000-d000-0000000302f1', 'p.webp', p_size, p_type,
    ('00000000-0000-4000-f000-00000000' || p_of)::uuid, p_picture) f);
end;
$$;
grant execute on function pg_temp.as_user(text), pg_temp.picture(text, text, text, bigint) to authenticated;
create temp table ids (name text primary key, id uuid);
grant all on ids to authenticated;

-- 1-3. Shape.
select results_eq(
  $$ select p.prosecdef, p.proconfig = array['search_path=""'], has_function_privilege('anon', p.oid, 'execute'),
            has_function_privilege('authenticated', p.oid, 'execute')
       from pg_proc p where p.oid = to_regprocedure('public.add_file(uuid,text,bigint,text,uuid,text)') $$,
  $$ values (true, true, false, true) $$,
  'add_file for pictures: security definer, empty search_path, authenticated only');
select results_eq(
  $$ select pg_get_constraintdef(c.oid) from pg_constraint c
      where c.conrelid = 'public.files'::regclass and c.contype = 'f'
        and pg_get_constraintdef(c.oid) like 'FOREIGN KEY (preview_of)%' $$,
  $$ values ('FOREIGN KEY (preview_of) REFERENCES files(id) ON DELETE RESTRICT'::text) $$,
  'preview_of refers to a file and refuses to lose it');
select results_eq(
  $$ select count(*) from pg_indexes where schemaname = 'public' and tablename = 'files'
        and indexdef like 'CREATE UNIQUE INDEX % (preview_of, kind)%' $$,
  $$ values (1::bigint) $$, 'one picture of each kind per file');

set local role authenticated;

-- 4-11. Who may add a picture, and to what.
select pg_temp.as_user('00000000-0000-4000-a000-00000000302c');
select throws_ok($$ select pg_temp.picture('302d', 'preview') $$, '42501', 'not_allowed', 'a client adds no preview');
select throws_ok($$ select pg_temp.picture('3021', 'small') $$, '42501', 'not_allowed', 'a client adds no small copy');
select pg_temp.as_user('00000000-0000-4000-a000-00000000302e');
select throws_ok($$ select pg_temp.picture('302d', 'preview') $$, '42501', 'not_allowed', 'nor does an outsider');
select pg_temp.as_user('00000000-0000-4000-a000-00000000302a');
select throws_ok($$ select pg_temp.picture('3024', 'preview') $$, '42501', 'not_allowed', 'not another workspace''s file');
select throws_ok($$ select public.add_file('00000000-0000-4000-d000-0000000302f3', 'p.webp', 10, 'image/webp',
  '00000000-0000-4000-f000-00000000302d', 'preview') $$, '42501', 'not_allowed', 'not a file of another project');
select throws_ok($$ select pg_temp.picture('3021', 'preview') $$, 'P0001', 'preview_not_allowed', 'an image gets no preview');
select throws_ok($$ select pg_temp.picture('3022', 'preview') $$, 'P0001', 'preview_not_allowed', 'nor a file still storing');
select throws_ok($$ select pg_temp.picture('3023', 'preview') $$, 'P0001', 'preview_not_allowed', 'nor a client''s upload');

-- 12-15. The type and the arguments.
select throws_ok($$ select pg_temp.picture('302d', 'preview', 'application/pdf') $$, 'P0001', 'type_not_allowed', 'a preview is an image');
select throws_ok($$ select pg_temp.picture('302d', 'preview', 'image/svg+xml') $$, 'P0001', 'type_not_allowed', 'never SVG');
select throws_ok($$ select pg_temp.picture('302d', 'large') $$, 'P0001', 'preview_not_allowed', 'there are two kinds of picture');
select throws_ok($$ select pg_temp.picture('302d', null) $$, 'P0001', 'preview_not_allowed', 'a picture names its kind');

-- 16-19. A preview, counted like any upload.
select lives_ok($$ insert into ids select 'preview', pg_temp.picture('302d', 'preview', 'image/png', 1000) $$, 'an owner adds a preview to a PDF');
select results_eq(
  $$ select f.kind, to_jsonb(f)->>'preview_of', f.state from public.files f join ids i on i.id = f.id where i.name = 'preview' $$,
  $$ values ('preview', '00000000-0000-4000-f000-00000000302d', 'storing') $$, 'the preview''s row');
reset role;
select is((select count(*) from private.file_uploads where user_id = '00000000-0000-4000-a000-00000000302a'),
  1::bigint, 'a preview counts towards the hourly cap');
set local role authenticated;
select throws_ok($$ select pg_temp.picture('302d', 'preview') $$, 'P0001', 'preview_not_allowed', 'one preview per file');
select throws_ok($$ select pg_temp.picture('302d', 'small') $$, 'P0001', 'preview_not_allowed', 'a PDF itself has no small copy');

-- 20-27. Small copies.
select lives_ok($$ insert into ids select 'small', pg_temp.picture('3021', 'small', 'image/jpeg', 100000) $$, 'an owner adds a small copy to an image');
select results_eq(
  $$ select f.kind, to_jsonb(f)->>'preview_of' from public.files f join ids i on i.id = f.id where i.name = 'small' $$,
  $$ values ('small', '00000000-0000-4000-f000-000000003021') $$, 'an image gets a small copy, up to 100 KB');
reset role;
select is((select count(*) from private.file_uploads where user_id = '00000000-0000-4000-a000-00000000302a'),
  1::bigint, 'a small copy doesn''t count towards the hourly cap');
set local role authenticated;
select throws_ok($$ select pg_temp.picture('3021', 'small') $$, 'P0001', 'preview_not_allowed', 'one small copy per image');
reset role;
update public.files f set state = 'stored' from ids i where i.id = f.id;
set local role authenticated;
select throws_ok($$ select f.file_id from ids i, public.add_file('00000000-0000-4000-d000-0000000302f1', 'p', 10, 'image/webp', i.id, 'small') f
  where i.name = 'small' $$, 'P0001', 'preview_not_allowed', 'a small copy has no small copy');
select throws_ok($$ select f.file_id from ids i, public.add_file('00000000-0000-4000-d000-0000000302f1', 'p', 10, 'image/gif', i.id, 'small') f
  where i.name = 'preview' $$, 'P0001', 'type_not_allowed', 'a small copy is WebP or JPEG');
select throws_ok($$ select f.file_id from ids i, public.add_file('00000000-0000-4000-d000-0000000302f1', 'p', 100001, 'image/webp', i.id, 'small') f
  where i.name = 'preview' $$, 'P0001', 'file_too_large', 'and at most 100 KB');
select lives_ok($$ insert into ids select 'preview-small', f.file_id from ids i,
  public.add_file('00000000-0000-4000-d000-0000000302f1', 'p', 10, 'image/webp', i.id, 'small') f where i.name = 'preview' $$,
  'a preview picture gets a small copy too');
select lives_ok($$ select public.add_file('00000000-0000-4000-d000-0000000302f1', 'n.txt', 1, 'text/plain') $$,
  'a plain upload still works');

-- 28-30. They are not deliverables.
select pg_temp.as_user('00000000-0000-4000-a000-00000000302c');
select throws_ok($$ select public.set_approval(id, 'approved', null) from ids where name = 'preview' $$,
  '42501', 'not_allowed', 'a preview can''t be approved');
select throws_ok($$ select public.set_approval(id, 'approved', null) from ids where name = 'small' $$,
  '42501', 'not_allowed', 'nor a small copy');
select results_eq($$ select count(*) from public.files where to_jsonb(files)->>'preview_of' is not null $$, $$ values (3::bigint) $$,
  'a member reads the pictures'' rows, so the download route serves them');

-- 31-32. Quota.
reset role;
insert into public.files (workspace_id, project_id, kind, name, content_type, size_bytes, state, uploaded_by) values
  ('00000000-0000-4000-c000-0000000302f1', '00000000-0000-4000-d000-0000000302f3', 'deliverable', 'big', 'text/plain',
   200000000 - (select sum(size_bytes) from public.files where workspace_id = '00000000-0000-4000-c000-0000000302f1'),
   'stored', '00000000-0000-4000-a000-00000000302a');
delete from public.files f using ids i where i.id = f.id and i.name = 'preview-small';
delete from ids where name = 'preview-small';
update public.files set size_bytes = size_bytes + 10 where name = 'big';
set local role authenticated;
select pg_temp.as_user('00000000-0000-4000-a000-00000000302a');
select throws_ok($$ select f.file_id from ids i, public.add_file('00000000-0000-4000-d000-0000000302f1', 'p', 1, 'image/webp', i.id, 'small') f
  where i.name = 'preview' $$, 'P0001', 'quota_exceeded', 'a small copy counts towards the quota');
select throws_ok($$ select public.add_file('00000000-0000-4000-d000-0000000302f1', 'n.txt', 1, 'text/plain') $$,
  'P0001', 'quota_exceeded', 'and the quota is full for everything else');
reset role;
delete from public.files where name = 'big';

-- 33-35. At the hourly cap.
insert into private.file_uploads (user_id) select '00000000-0000-4000-a000-00000000302a' from generate_series(1, 30);
insert into public.files (id, workspace_id, project_id, kind, name, content_type, size_bytes, state, uploaded_by) values
  ('00000000-0000-4000-f000-000000003025', '00000000-0000-4000-c000-0000000302f1', '00000000-0000-4000-d000-0000000302f1',
   'deliverable', 'more.zip', 'application/zip', 1, 'stored', '00000000-0000-4000-a000-00000000302a');
set local role authenticated;
select throws_ok($$ select pg_temp.picture('3025', 'preview') $$, 'P0001', 'upload_rate_limited', 'a preview stops at the hourly cap');
select lives_ok($$ insert into ids select 'preview-small', f.file_id from ids i,
  public.add_file('00000000-0000-4000-d000-0000000302f1', 'p', 10, 'image/webp', i.id, 'small') f where i.name = 'preview' $$,
  'a small copy is still accepted at the hourly cap');
reset role;
select throws_ok($$ delete from public.files where id = '00000000-0000-4000-f000-00000000302d' $$, '23503', null,
  'a file whose picture''s row is there can''t be dropped');
update public.files set state = 'stored';

-- 36-44. Deleting goes picture first, leaves no row, and nothing is added to a file being deleted.
set local role authenticated;
-- An owner who is a client now keeps no say over pictures on someone else's file.
reset role;
update public.files set uploaded_by = '00000000-0000-4000-a000-00000000302c' where id in (select id from ids);
set local role authenticated;
select pg_temp.as_user('00000000-0000-4000-a000-00000000302c');
select throws_ok($$ select public.start_delete(id) from ids where name = 'preview-small' $$, '42501', 'not_allowed',
  'uploading a picture gives no right to delete it');
select throws_ok($$ select public.start_delete(id) from ids where name = 'small' $$, '42501', 'not_allowed',
  'nor its small copy');
select pg_temp.as_user('00000000-0000-4000-a000-00000000302a');
select throws_ok($$ select public.start_delete('00000000-0000-4000-f000-00000000302d') $$, 'P0001', 'file_has_pictures',
  'a file with a preview is not deleted before it');
select throws_ok($$ select public.start_delete(id) from ids where name = 'preview' $$, 'P0001', 'file_has_pictures',
  'a preview with a small copy is not deleted before that');
select results_eq($$ select state from public.files where id = '00000000-0000-4000-f000-00000000302d' $$,
  $$ values ('stored') $$, 'a refused delete changes nothing');
select lives_ok($$ select public.start_delete(id), public.finish_delete(id) from ids where name = 'preview-small' $$, 'the preview''s small copy goes');
select lives_ok($$ select public.start_delete(id), public.finish_delete(id) from ids where name = 'preview' $$, 'then the preview');
select lives_ok($$ select public.start_delete('00000000-0000-4000-f000-00000000302d') $$, 'then the file');
select throws_ok($$ select pg_temp.picture('302d', 'preview') $$, 'P0001', 'preview_not_allowed',
  'no preview is added to a file being deleted');
select lives_ok($$ select public.finish_delete('00000000-0000-4000-f000-00000000302d') $$, 'the file''s row goes');
select is_empty($$ select 1 from public.files f where f.id in (select id from ids where name like 'preview%')
  or f.id = '00000000-0000-4000-f000-00000000302d' $$, 'nothing of it is left');
reset role;
select * from finish();
rollback;
