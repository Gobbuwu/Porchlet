-- Files and storage: the two buckets, files and upload slots (shape, grants, policies), the helpers,
-- start_upload, register_file, and the storage.objects policies, run here as SQL as the API role
-- (Storage runs the same policies as that role; the same flow through the Storage API, the server's
-- copy included, is measured in M3.md section 9, PR 1). Clients upload into the uploads bucket only;
-- the server copies each upload into deliverables with the secret key (owner null) before the user
-- registers it (ADR 0035). Approvals are in 110_approvals.test.sql;
-- parallel calls are in scripts/ci/db-race-check.sh.
-- Covers: public.files, private.upload_slots
begin;
select plan(202);

-- A owns X; C and G are clients of X; B owns Y; D is a client of Y; E belongs to nothing.
insert into auth.users (id, email, email_confirmed_at) values
  ('00000000-0000-4000-a000-00000000000a', 'a@example.test', now()),
  ('00000000-0000-4000-a000-00000000000b', 'b@example.test', now()),
  ('00000000-0000-4000-a000-00000000000c', 'c@example.test', now()),
  ('00000000-0000-4000-a000-00000000000d', 'd@example.test', now()),
  ('00000000-0000-4000-a000-00000000000e', 'e@example.test', now()),
  ('00000000-0000-4000-a000-0000000000c2', 'g@example.test', now());
insert into public.workspaces (id, name, created_by) values
  ('00000000-0000-4000-c000-0000000000f1', 'X', '00000000-0000-4000-a000-00000000000a'),
  ('00000000-0000-4000-c000-0000000000f2', 'Y', '00000000-0000-4000-a000-00000000000b');
insert into public.workspace_members (workspace_id, user_id, role) values
  ('00000000-0000-4000-c000-0000000000f1', '00000000-0000-4000-a000-00000000000a', 'owner'),
  ('00000000-0000-4000-c000-0000000000f1', '00000000-0000-4000-a000-00000000000c', 'client'),
  ('00000000-0000-4000-c000-0000000000f1', '00000000-0000-4000-a000-0000000000c2', 'client'),
  ('00000000-0000-4000-c000-0000000000f2', '00000000-0000-4000-a000-00000000000b', 'owner'),
  ('00000000-0000-4000-c000-0000000000f2', '00000000-0000-4000-a000-00000000000d', 'client');
-- PX and PZ (archived) are in X, PY in Y.
insert into public.projects (id, workspace_id, name, status) values
  ('00000000-0000-4000-d000-0000000000f1', '00000000-0000-4000-c000-0000000000f1', 'PX', 'active'),
  ('00000000-0000-4000-d000-0000000000f3', '00000000-0000-4000-c000-0000000000f1', 'PZ', 'archived'),
  ('00000000-0000-4000-d000-0000000000f2', '00000000-0000-4000-c000-0000000000f2', 'PY', 'active');

-- Slots made during the test, readable as authenticated.
create temp table slots (name text primary key, file_id uuid, path text);
grant select, insert on slots to authenticated;

-- Acts as a user (null: a JWT with no sub).
create function pg_temp.login(p uuid) returns void language sql as $$
  select set_config('request.jwt.claims',
    case when p is null then '{"role":"authenticated"}'
         else json_build_object('sub', p, 'role', 'authenticated')::text end, true);
$$;
grant execute on function pg_temp.login(uuid) to authenticated;
-- Makes a slot as a user and records it.
create function pg_temp.slot(p_name text, p_user uuid, p_size bigint default 100,
                             p_project uuid default '00000000-0000-4000-d000-0000000000f1') returns void
language sql as $$
  select pg_temp.login(p_user);
  insert into slots select p_name, s.file_id, s.object_path
    from public.start_upload(p_project, p_name || '.pdf', p_size) s;
$$;
grant execute on function pg_temp.slot(text, uuid, bigint, uuid) to authenticated;
-- Stand in for the Storage API (run as postgres): the client's upload into the uploads bucket, and
-- the server's copy into deliverables (a secret-key upload stores no owner, measured, ADR 0035).
create function pg_temp.upload(p_path text, p_owner uuid, p_size bigint) returns void language sql as $$
  insert into storage.objects (bucket_id, name, owner_id, metadata)
  values ('uploads', p_path, p_owner::text, jsonb_build_object('size', p_size, 'mimetype', 'application/pdf'));
$$;
create function pg_temp.copy(p_path text, p_size bigint) returns void language sql as $$
  insert into storage.objects (bucket_id, name, owner_id, metadata)
  values ('deliverables', p_path, null, jsonb_build_object('size', p_size, 'mimetype', 'application/pdf'));
$$;
-- Both: an upload the server has copied, ready to register.
create function pg_temp.put(p_path text, p_owner uuid, p_size bigint) returns void language sql as $$
  select pg_temp.upload(p_path, p_owner, p_size);
  select pg_temp.copy(p_path, p_size);
$$;
create function pg_temp.path(p_name text) returns text language sql as $$
  select path from slots where name = p_name;
$$;
grant execute on function pg_temp.path(text) to authenticated;

-- Supabase's protect_objects_delete trigger refuses SQL deletes unless this is set; with it set the
-- delete policy alone decides, as it does for the Storage API's removes.
set local storage.allow_delete_query = 'true';

-- Buckets -----------------------------------------------------------------------------------------
select results_eq(
  $$ select id::text, public, file_size_limit, versioning_status from storage.buckets
      where id in ('uploads', 'deliverables') order by id $$,
  $$ values ('deliverables', false, 10485760::bigint, 'DISABLED'::text), ('uploads', false, 10485760::bigint, 'DISABLED'::text) $$,
  'buckets uploads and deliverables exist, are private, take 10 MiB per file and keep no old versions');
select ok((select allowed_mime_types from storage.buckets where id = 'uploads')
          = (select allowed_mime_types from storage.buckets where id = 'deliverables'),
  'the uploads bucket accepts the same types as deliverables');
select results_eq(
  $$ select unnest(allowed_mime_types) collate "default" from storage.buckets where id = 'deliverables' order by 1 $$,
  $$ values ('application/msword'), ('application/pdf'),
            ('application/vnd.ms-excel'), ('application/vnd.ms-powerpoint'),
            ('application/vnd.oasis.opendocument.presentation'), ('application/vnd.oasis.opendocument.spreadsheet'),
            ('application/vnd.oasis.opendocument.text'),
            ('application/vnd.openxmlformats-officedocument.presentationml.presentation'),
            ('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'),
            ('application/vnd.openxmlformats-officedocument.wordprocessingml.document'),
            ('application/zip'), ('audio/mpeg'), ('image/gif'), ('image/jpeg'), ('image/png'), ('image/webp'),
            ('text/csv'), ('text/plain'), ('video/mp4') $$,
  'the bucket accepts exactly the ADR 0034 types');
select is_empty(
  $$ select t from storage.buckets b, unnest(b.allowed_mime_types) t
      where b.id = 'deliverables'
        and t ~* '(svg|html|javascript|ecmascript|\+xml$|^(text|application)/xml$|\*)' $$,
  'no SVG, HTML, XHTML, XML, script or wildcard type is accepted');

-- Shape -------------------------------------------------------------------------------------------
select has_table('public', 'files', 'public.files exists');
select has_table('private', 'upload_slots', 'private.upload_slots exists');
select is_empty(
  $$ select c.oid::regclass::text from pg_class c
      where c.oid in ('public.files'::regclass, 'private.upload_slots'::regclass) and not c.relrowsecurity $$,
  'row level security is on for files and upload_slots');
select throws_ok(
  $$ insert into public.files (id, workspace_id, project_id, object_path, object_id, file_name, size_bytes, kind, uploaded_by)
     values ('00000000-0000-4000-e000-000000000001', '00000000-0000-4000-c000-0000000000f1',
             '00000000-0000-4000-d000-0000000000f2',
             '00000000-0000-4000-c000-0000000000f1/00000000-0000-4000-d000-0000000000f2/00000000-0000-4000-e000-000000000001',
             gen_random_uuid(), 'x.pdf', 1, 'deliverable', '00000000-0000-4000-a000-00000000000a') $$,
  '23503', null, 'a file row cannot name a project of another workspace (composite foreign key)');
select throws_ok(
  $$ insert into public.files (id, workspace_id, project_id, object_path, object_id, file_name, size_bytes, kind, uploaded_by)
     values ('00000000-0000-4000-e000-000000000001', '00000000-0000-4000-c000-0000000000f1',
             '00000000-0000-4000-d000-0000000000f1',
             '00000000-0000-4000-c000-0000000000f2/00000000-0000-4000-d000-0000000000f2/00000000-0000-4000-e000-000000000001',
             gen_random_uuid(), 'x.pdf', 1, 'deliverable', '00000000-0000-4000-a000-00000000000a') $$,
  '23514', null, 'a file row''s path must be made of its own workspace, project and id');
select throws_ok(
  $$ insert into public.files (id, workspace_id, project_id, object_path, object_id, file_name, size_bytes, kind, uploaded_by)
     values ('00000000-0000-4000-e000-000000000001', '00000000-0000-4000-c000-0000000000f1',
             '00000000-0000-4000-d000-0000000000f1',
             '00000000-0000-4000-c000-0000000000f1/00000000-0000-4000-d000-0000000000f1/00000000-0000-4000-e000-000000000001',
             gen_random_uuid(), e'x\r\nSet-Cookie: a=b', 1, 'deliverable', '00000000-0000-4000-a000-00000000000a') $$,
  '23514', null, 'a file name with CR or LF is rejected');
select throws_ok(
  $$ insert into public.files (id, workspace_id, project_id, object_path, object_id, file_name, size_bytes, kind, uploaded_by)
     values ('00000000-0000-4000-e000-000000000001', '00000000-0000-4000-c000-0000000000f1',
             '00000000-0000-4000-d000-0000000000f1',
             '00000000-0000-4000-c000-0000000000f1/00000000-0000-4000-d000-0000000000f1/00000000-0000-4000-e000-000000000001',
             gen_random_uuid(), e'invoice\u202Efdp.exe', 1, 'deliverable', '00000000-0000-4000-a000-00000000000a') $$,
  '23514', null, 'a file name with a right-to-left override is rejected');

-- Policies and grants -----------------------------------------------------------------------------
select results_eq(
  $$ select c.relname::text || '.' || p.polname::text || ':' || p.polcmd::text || ':' || p.polpermissive::text || ':'
            || array_to_string(array(select r::regrole::text from unnest(p.polroles) r), ',') collate "default"
       from pg_policy p join pg_class c on c.oid = p.polrelid
      where c.oid in ('public.files'::regclass, 'storage.objects'::regclass)
      order by 1 $$,
  $$ values ('files.files_delete_uploader_or_owner:d:true:authenticated'),
            ('files.files_select_member:r:true:authenticated'),
            ('objects.deliverables_delete_allowed:d:true:authenticated'),
            ('objects.deliverables_select_registered:r:true:authenticated'),
            ('objects.uploads_insert_live_slot:a:true:authenticated') $$,
  'files and storage.objects have exactly the expected policies (no update policy, no insert into deliverables, none for anon)');
select results_eq(
  $$ select p.priv collate "default" from (values ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE'), ('TRUNCATE'),
                                       ('REFERENCES'), ('TRIGGER')) p (priv)
      where has_table_privilege('authenticated', 'public.files', p.priv) order by 1 $$,
  $$ values ('DELETE'), ('SELECT') $$,
  'authenticated has table-level SELECT and DELETE on files only');
select ok(not has_any_column_privilege('authenticated', 'public.files', 'insert,update,references'),
  'authenticated may insert or update no files column');
select ok(not has_any_column_privilege('anon', 'public.files', 'select,insert,update,references'),
  'anon has no privileges on files');
select ok(not has_table_privilege('authenticated', 'private.upload_slots', 'select,insert,update,delete'),
  'authenticated has no privileges on private.upload_slots');
select is_empty(
  $$ select p.oid::regprocedure::text from pg_proc p
      where p.oid in ('private.open_upload_paths()'::regprocedure, 'private.readable_object_ids()'::regprocedure,
                      'private.deletable_object_ids()'::regprocedure,
                      'public.start_upload(uuid,text,bigint)'::regprocedure, 'public.check_upload(text)'::regprocedure,
                      'public.register_file(text)'::regprocedure, 'public.set_approval(uuid,text,text)'::regprocedure)
        and (not p.prosecdef or p.proconfig is distinct from array['search_path=""']) $$,
  'every M3 RPC and policy helper is security definer with search_path pinned to empty');
select ok(not has_function_privilege('authenticated', 'private.clean_text(text)', 'execute')
          and not has_function_privilege('authenticated', 'private.upload_buckets()', 'execute'),
  'authenticated cannot execute private.clean_text or upload_buckets (used by the RPCs)');
select is_empty(
  $$ select f from unnest(array['public.start_upload(uuid,text,bigint)', 'public.check_upload(text)',
                                'public.register_file(text)', 'public.set_approval(uuid,text,text)']) f
      where has_function_privilege('anon', f, 'execute') $$,
  'anon cannot execute start_upload, check_upload, register_file or set_approval');

-- start_upload ------------------------------------------------------------------------------------
set local role authenticated;
select pg_temp.login(null);
select throws_ok($$ select * from public.start_upload('00000000-0000-4000-d000-0000000000f1', 'a.pdf', 1) $$,
  '42501', 'not_allowed', 'a JWT with no sub cannot start an upload');
select pg_temp.login('00000000-0000-4000-a000-00000000000e');
select throws_ok($$ select * from public.start_upload('00000000-0000-4000-d000-0000000000f1', 'a.pdf', 1) $$,
  '42501', 'not_allowed', 'outsider E cannot start an upload into X');
select throws_ok($$ select * from public.start_upload('00000000-0000-4000-d000-0000000000f1', '', 10485761) $$,
  '42501', 'not_allowed', 'outsider E gets not_allowed before the name and size checks (nothing learned about X)');
select pg_temp.login('00000000-0000-4000-a000-00000000000b');
select throws_ok($$ select * from public.start_upload('00000000-0000-4000-d000-0000000000f1', 'a.pdf', 1) $$,
  '42501', 'not_allowed', 'B, owner of another workspace, cannot start an upload into X');
select pg_temp.login('00000000-0000-4000-a000-00000000000c');
select throws_ok($$ select * from public.start_upload('00000000-0000-4000-d000-0000000000f2', 'a.pdf', 1) $$,
  '42501', 'not_allowed', 'client C of X cannot start an upload into Y''s project');
select throws_ok($$ select * from public.start_upload('00000000-0000-4000-d000-00000000ffff', 'a.pdf', 1) $$,
  '42501', 'not_allowed', 'a project that does not exist gives the same not_allowed');
select throws_ok($$ select * from public.start_upload('00000000-0000-4000-d000-0000000000f3', 'a.pdf', 1) $$,
  'P0001', 'project_archived', 'no uploads into an archived project');
select throws_ok($$ select * from public.start_upload('00000000-0000-4000-d000-0000000000f1', '', 1) $$,
  'P0001', 'invalid_file_name', 'an empty file name is refused');
select throws_ok($$ select * from public.start_upload('00000000-0000-4000-d000-0000000000f1', repeat('x', 201), 1) $$,
  'P0001', 'invalid_file_name', 'a file name over 200 characters is refused');
select throws_ok($$ select * from public.start_upload('00000000-0000-4000-d000-0000000000f1', e'a\nb.pdf', 1) $$,
  'P0001', 'invalid_file_name', 'a file name with a line break is refused');
select throws_ok($$ select * from public.start_upload('00000000-0000-4000-d000-0000000000f1', e'a\u2066b.pdf', 1) $$,
  'P0001', 'invalid_file_name', 'a file name with a bidi isolate is refused');
reset role;
select is_empty(
  $$ select c from unnest(array[e'\u0007', e'\u0085', e'\u2028', e'\u2029', e'\u061C', e'\u200E', e'\u200F',
                                e'\u202A', e'\u202D', e'\u202E', e'\u2066', e'\u2069']) c
      where private.valid_text('a' || c || 'b', 1, 200, false) $$,
  'control characters, line and paragraph separators and every bidi control are refused');
select is_empty(
  $$ select c from unnest(array[e'\u200B', e'\u200C', e'\u200D', e'\uFE0F', e'\uFEFF', e'\u00AD', e'\U000E0041',
                                e'\uFFF9', e'\u034F', e'\u180B', e'\u3164']) c
      where not private.valid_text('a' || c || 'b', 1, 200, false) $$,
  'joiners, variation selectors, tags, soft hyphen and other invisible format characters are accepted inside text (emoji and scripts need them)');
select ok(private.valid_text(e'Launch \u2764\uFE0F \U0001F469\u200D\U0001F4BB \U0001F3F4\U000E0067\U000E0062\U000E0073\U000E0063\U000E0074\U000E007F.pdf', 1, 200, false),
  'emoji with a variation selector, a ZWJ sequence and a tag flag are accepted');
select ok(private.valid_text('Résumé – Q3 (v2) 日本語 ✓.pdf', 1, 200, false), 'ordinary accented, CJK and symbol names are accepted');
select is_empty(
  $$ select c from unnest(array[e'\u0020', e'\u00A0', e'\u1680', e'\u2000', e'\u2001', e'\u2002', e'\u2003', e'\u2004',
                                e'\u2005', e'\u2006', e'\u2007', e'\u2008', e'\u2009', e'\u200A', e'\u202F', e'\u205F',
                                e'\u3000', e'\u2800']) c
      where private.valid_text(c, 1, 200, false) or private.valid_text(c || c, 1, 200, false) or private.valid_text(c || 'a.pdf', 1, 200, false)
         or private.valid_text('a.pdf' || c, 1, 200, false) $$,
  'every Unicode space separator and the blank Braille pattern is refused alone, doubled, leading or trailing');
select ok(private.valid_text(e'a\u00A0b\u3000c.pdf', 1, 200, false), 'a no-break or ideographic space inside a name is accepted');
-- Every code point, against the counts printed by scripts/dev/file-name-chars.py. The classes are
-- explicit code point ranges, so nothing depends on the Unicode version Postgres was built with.
select ok(private.valid_text(e'Tired \U0001FAE9.pdf', 1, 200, false),
  'a code point assigned after Unicode 15.1 (U+1FAE9, an emoji of Unicode 16) is accepted');
select ok(not private.valid_text(e'\u200B\u2060\uFEFF', 1, 200, false) and not private.valid_text(e'\u3164', 1, 200, false),
  'text of only invisible characters is refused (it needs one visible character)');
select is((select count(*)::int from generate_series(1, 1114111) c
            where c not between 55296 and 57343 and private.valid_text('a' || chr(c) || 'b', 1, 200, false)), 1111985,
  'exactly 1111985 code points are accepted inside a name: all but the 78 controls, separators and bidi controls');
select is((select count(*)::int from generate_series(1, 1114111) c
            where c not between 55296 and 57343 and private.valid_text(chr(c), 1, 200, false)), 1107805,
  'exactly 1107805 code points are accepted as a one-character name (no blank or invisible-only names)');
select is_empty($$ select c from generate_series(1, 1114111) c where c not between 55296 and 57343
                     and (private.valid_text('a' || chr(c) || 'b', 1, 200, false)
                           is distinct from private.valid_text(('a' || chr(c) || 'b') collate "C", 1, 200, false)
                          or private.valid_text(chr(c), 1, 200, false)
                           is distinct from private.valid_text(chr(c) collate "C", 1, 200, false)) $$,
  'every code point gets the same answer under the C collation, inside a name and alone (nothing depends on the locale)');
select ok(not private.valid_text(('a' || chr(133) || 'b.pdf') collate "C", 1, 200, false),
  'a C1 control (NEL, U+0085) is refused under the C collation too');
set local role authenticated;
select pg_temp.login('00000000-0000-4000-a000-00000000000c');
select throws_ok($$ select * from public.start_upload('00000000-0000-4000-d000-0000000000f1', '   ', 1) $$,
  'P0001', 'invalid_file_name', 'a name of only spaces is refused');
select throws_ok($$ select * from public.start_upload('00000000-0000-4000-d000-0000000000f1', ' a.pdf', 1) $$,
  'P0001', 'invalid_file_name', 'a name with a leading space is refused');
select throws_ok($$ select * from public.start_upload('00000000-0000-4000-d000-0000000000f1', 'a.pdf', 10485761) $$,
  'P0001', 'file_too_large', 'a file over the bucket''s 10 MiB limit is refused');
select throws_ok($$ select * from public.start_upload('00000000-0000-4000-d000-0000000000f1', 'a.pdf', -1) $$,
  'P0001', 'file_too_large', 'a negative size is refused');
select throws_ok($$ select * from public.start_upload('00000000-0000-4000-d000-0000000000f1', 'a.pdf', null) $$,
  'P0001', 'file_too_large', 'a missing size is refused');
select lives_ok($$ select pg_temp.slot('c1', '00000000-0000-4000-a000-00000000000c') $$,
  'client C starts an upload into PX');
select pg_temp.login('00000000-0000-4000-a000-00000000000c');
select matches(pg_temp.path('c1'),
  '^00000000-0000-4000-c000-0000000000f1/00000000-0000-4000-d000-0000000000f1/[0-9a-f-]{36}$',
  'the path is <workspace>/<project>/<uuid>, chosen by the server');
select is((select split_part(path, '/', 3) from slots where name = 'c1'), (select file_id::text from slots where name = 'c1'),
  'the last part of the path is the future file id');
select lives_ok($$ select pg_temp.slot('max', '00000000-0000-4000-a000-00000000000c', 10485760) $$,
  'a file of exactly 10 MiB is accepted');
reset role;
select results_eq(
  $$ select user_id, file_name, declared_bytes, registered_at is null, expires_at - created_at
       from private.upload_slots where id = (select file_id from slots where name = 'c1') $$,
  $$ values ('00000000-0000-4000-a000-00000000000c'::uuid, 'c1.pdf'::text, 100::bigint, true, interval '2 hours') $$,
  'the slot records the caller, the name and the declared size, is open, and lives 2 hours (it only reserves quota, ADR 0035)');

-- Storage insert policy (an upload is an insert into the uploads bucket as the user) ------------
set local role authenticated;
select pg_temp.login('00000000-0000-4000-a000-00000000000c');
select lives_ok(
  $$ insert into storage.objects (bucket_id, name, owner_id, metadata)
     values ('uploads', pg_temp.path('c1'), '00000000-0000-4000-a000-00000000000c',
             '{"size": 100, "mimetype": "application/pdf"}') $$,
  'C uploads to their own open slot');
select throws_ok(
  $$ insert into storage.objects (bucket_id, name, owner_id)
     values ('deliverables', pg_temp.path('c1'), '00000000-0000-4000-a000-00000000000c') $$,
  '42501', null, 'C cannot write their own open slot''s path in deliverables (only the server writes there)');
select throws_ok(
  $$ insert into storage.objects (bucket_id, name, owner_id)
     values ('uploads', '00000000-0000-4000-c000-0000000000f1/00000000-0000-4000-d000-0000000000f1/00000000-0000-4000-e000-0000000000aa',
             '00000000-0000-4000-a000-00000000000c') $$,
  '42501', null, 'C cannot upload to a path in X that is no slot');
select throws_ok(
  $$ insert into storage.objects (bucket_id, name) values ('uploads', 'x.pdf') $$,
  '42501', null, 'C cannot upload to the bucket root');
select pg_temp.slot('a1', '00000000-0000-4000-a000-00000000000a');
select pg_temp.login('00000000-0000-4000-a000-00000000000a');
select throws_ok(
  $$ insert into storage.objects (bucket_id, name) values ('deliverables', pg_temp.path('a1')) $$,
  '42501', null, 'owner A cannot write deliverables either, not even at their own open slot''s path');
select pg_temp.login('00000000-0000-4000-a000-00000000000c');
select throws_ok(
  $$ insert into storage.objects (bucket_id, name) values ('uploads', pg_temp.path('a1')) $$,
  '42501', null, 'C cannot upload to owner A''s open slot');
select pg_temp.slot('c2', '00000000-0000-4000-a000-00000000000c');
select pg_temp.login('00000000-0000-4000-a000-00000000000c');
select throws_ok(
  $$ insert into storage.objects (bucket_id, name) values ('other-bucket', pg_temp.path('c2')) $$,
  '42501', null, 'C''s slot path is refused in any other bucket');
reset role;
update private.upload_slots set expires_at = now() - interval '1 second'
 where id = (select file_id from slots where name = 'c2');
set local role authenticated;
select pg_temp.login('00000000-0000-4000-a000-00000000000c');
select throws_ok(
  $$ insert into storage.objects (bucket_id, name) values ('uploads', pg_temp.path('c2')) $$,
  '42501', null, 'C cannot upload to their own expired slot');
select pg_temp.slot('w1', '00000000-0000-4000-a000-00000000000c');
reset role;
update private.upload_slots set created_at = now() - interval '1 hour 59 minutes'
 where id = (select file_id from slots where name = 'w1');
set local role authenticated;
select pg_temp.login('00000000-0000-4000-a000-00000000000c');
select lives_ok(
  $$ insert into storage.objects (bucket_id, name) values ('uploads', pg_temp.path('w1')) $$,
  'C can still upload to their live slot 1 hour 59 minutes after it started (no link window, ADR 0035)');
select is_empty($$ delete from storage.objects where name = pg_temp.path('w1') returning 1 $$,
  'C cannot remove their own upload from the uploads bucket (no delete policy there)');
select is_empty($$ update storage.objects set metadata = '{"size": 0}' where name = pg_temp.path('w1') returning 1 $$,
  'nor change it (no update policy)');
reset role;
delete from private.upload_slots where id = (select file_id from slots where name = 'w1');
set local role authenticated;
select pg_temp.slot('c3', '00000000-0000-4000-a000-00000000000c');
reset role;
update private.upload_slots set registered_at = now() where id = (select file_id from slots where name = 'c3');
set local role authenticated;
select pg_temp.login('00000000-0000-4000-a000-00000000000c');
select throws_ok(
  $$ insert into storage.objects (bucket_id, name) values ('uploads', pg_temp.path('c3')) $$,
  '42501', null, 'C cannot upload to their own closed slot');
select pg_temp.slot('g1', '00000000-0000-4000-a000-0000000000c2');
reset role;
delete from public.workspace_members where user_id = '00000000-0000-4000-a000-0000000000c2';
set local role authenticated;
select pg_temp.login('00000000-0000-4000-a000-0000000000c2');
select throws_ok(
  $$ insert into storage.objects (bucket_id, name) values ('uploads', pg_temp.path('g1')) $$,
  '42501', null, 'G, removed from X, cannot upload to their slot made while a member');
reset role;
insert into public.workspace_members (workspace_id, user_id, role)
values ('00000000-0000-4000-c000-0000000000f1', '00000000-0000-4000-a000-0000000000c2', 'client');
set local role anon;
select throws_ok(
  $$ insert into storage.objects (bucket_id, name) values ('uploads', 'anon.pdf') $$,
  '42501', null, 'anon cannot upload');
reset role;

-- Unregistered objects are unreadable --------------------------------------------------------------
set local role authenticated;
select pg_temp.login('00000000-0000-4000-a000-00000000000c');
select is_empty($$ select 1 from storage.objects where name = pg_temp.path('c1') $$,
  'C cannot read their own upload (the uploads bucket has no select policy)');
select pg_temp.login('00000000-0000-4000-a000-00000000000a');
select is_empty($$ select 1 from storage.objects where name = pg_temp.path('c1') $$,
  'owner A cannot read C''s upload before it is registered');

-- check_upload (asked by the server, with the user's session, before it copies) -------------------
select pg_temp.login('00000000-0000-4000-a000-00000000000c');
select is(public.check_upload(pg_temp.path('c1')), 100::bigint,
  'check_upload confirms C''s own upload in a live slot and gives its declared size');
select pg_temp.login(null);
select throws_ok($$ select public.check_upload(pg_temp.path('c1')) $$, '42501', 'not_allowed',
  'a JWT with no sub gets not_allowed from check_upload');
select pg_temp.login('00000000-0000-4000-a000-00000000000a');
select throws_ok($$ select public.check_upload(pg_temp.path('c1')) $$, '42501', 'not_allowed',
  'owner A gets not_allowed for C''s upload (the server copies only the caller''s own)');
select throws_ok($$ select public.check_upload(pg_temp.path('a1')) $$, 'P0001', 'upload_missing',
  'check_upload gives upload_missing for A''s live slot with nothing uploaded');
select pg_temp.login('00000000-0000-4000-a000-00000000000c');
select throws_ok($$ select public.check_upload(pg_temp.path('c2')) $$, '42501', 'not_allowed',
  'check_upload refuses C''s expired slot');
select throws_ok($$ select public.check_upload(pg_temp.path('c3')) $$, '42501', 'not_allowed',
  'check_upload refuses C''s closed slot');

-- register_file -----------------------------------------------------------------------------------
select pg_temp.login(null);
select throws_ok($$ select public.register_file(pg_temp.path('c1')) $$, '42501', 'not_allowed',
  'a JWT with no sub cannot register a file');
select pg_temp.login('00000000-0000-4000-a000-00000000000a');
select throws_ok($$ select public.register_file(pg_temp.path('c1')) $$, '42501', 'not_allowed',
  'owner A cannot register C''s upload');
select throws_ok($$ select public.register_file('00000000-0000-4000-c000-0000000000f1/x/y') $$, '42501', 'not_allowed',
  'a path with no slot is not_allowed');
select throws_ok($$ select public.register_file(pg_temp.path('a1')) $$, 'P0001', 'upload_missing',
  'A cannot register a slot with no object');
reset role;
-- An upload at A's slot path that someone else stored (only the secret key could), copied.
select pg_temp.put(pg_temp.path('a1'), '00000000-0000-4000-a000-00000000000c', 10);
set local role authenticated;
select pg_temp.login('00000000-0000-4000-a000-00000000000a');
select throws_ok($$ select public.register_file(pg_temp.path('a1')) $$, 'P0001', 'upload_missing',
  'A cannot register an upload at their path that another user stored');
select throws_ok($$ select public.check_upload(pg_temp.path('a1')) $$, 'P0001', 'upload_missing',
  'nor have the server copy it (check_upload wants the caller''s own upload)');
reset role;
-- Make it A's own upload for the rest of the test.
update storage.objects set owner_id = '00000000-0000-4000-a000-00000000000a'
 where bucket_id = 'uploads' and name = pg_temp.path('a1');
-- C's upload (stored above) before the server has copied it.
set local role authenticated;
select pg_temp.login('00000000-0000-4000-a000-00000000000c');
select throws_ok($$ select public.register_file(pg_temp.path('c1')) $$, 'P0001', 'upload_missing',
  'C cannot register an upload the server has not copied into deliverables');
reset role;
-- A copy with an owner was not written by the server (a secret-key upload stores none).
insert into storage.objects (bucket_id, name, owner_id, metadata)
values ('deliverables', pg_temp.path('c1'), '00000000-0000-4000-a000-00000000000c',
        '{"size": 100, "mimetype": "application/pdf"}');
set local role authenticated;
select pg_temp.login('00000000-0000-4000-a000-00000000000c');
select throws_ok($$ select public.register_file(pg_temp.path('c1')) $$, 'P0001', 'upload_missing',
  'a deliverables object with an owner is not taken as the server''s copy');
reset role;
update storage.objects set owner_id = null where bucket_id = 'deliverables' and name = pg_temp.path('c1');
set local role authenticated;
select pg_temp.login('00000000-0000-4000-a000-00000000000c');
select lives_ok($$ select public.register_file(pg_temp.path('c1')) $$, 'C registers their upload once the server has copied it');
select pg_temp.login('00000000-0000-4000-a000-00000000000a');
select lives_ok($$ select public.register_file(pg_temp.path('a1')) $$, 'A registers their upload');
reset role;
select results_eq(
  $$ select f.id, f.file_name, f.size_bytes, f.kind, f.uploaded_by from public.files f
      where f.object_path in (pg_temp.path('c1'), pg_temp.path('a1')) order by f.kind $$,
  $$ values ((select file_id from slots where name = 'c1'), 'c1.pdf'::text, 100::bigint, 'client_upload'::text,
             '00000000-0000-4000-a000-00000000000c'::uuid),
            ((select file_id from slots where name = 'a1'), 'a1.pdf'::text, 10::bigint, 'deliverable'::text,
             '00000000-0000-4000-a000-00000000000a'::uuid) $$,
  'the rows take the id and name from the slot, the size from storage, the kind from the role, the uploader from the JWT');
select is((select count(*)::int from public.files f join storage.objects o on o.id = f.object_id and o.name = f.object_path
            where o.bucket_id = 'deliverables' and o.owner_id is null
              and f.object_path in (pg_temp.path('c1'), pg_temp.path('a1'))), 2,
  'each row records the id of the server''s copy in deliverables');
select is((select count(*)::int from private.upload_slots
            where id in (select file_id from slots where name in ('c1', 'a1')) and registered_at is not null), 2,
  'registering closes both slots');
set local role authenticated;
select pg_temp.login('00000000-0000-4000-a000-00000000000c');
select throws_ok($$ select public.register_file(pg_temp.path('c1')) $$, 'P0001', 'upload_already_registered',
  'a slot registers only once');
select throws_ok($$ select public.register_file(pg_temp.path('c2')) $$, 'P0001', 'upload_expired',
  'an expired slot cannot be registered');
reset role;
select pg_temp.put(pg_temp.path('g1'), '00000000-0000-4000-a000-0000000000c2', 10);
delete from public.workspace_members where user_id = '00000000-0000-4000-a000-0000000000c2';
set local role authenticated;
select pg_temp.login('00000000-0000-4000-a000-0000000000c2');
select throws_ok($$ select public.register_file(pg_temp.path('g1')) $$, '42501', 'not_allowed',
  'G, removed from X after uploading, cannot register (the late upload stays unregistered)');
select throws_ok($$ select public.check_upload(pg_temp.path('g1')) $$, '42501', 'not_allowed',
  'nor have the server copy it (check_upload refuses a removed member)');
reset role;
insert into public.workspace_members (workspace_id, user_id, role)
values ('00000000-0000-4000-c000-0000000000f1', '00000000-0000-4000-a000-0000000000c2', 'client');
-- C's next slot, then the project is archived before C registers.
select pg_temp.slot('c4', '00000000-0000-4000-a000-00000000000c');
reset role;
select pg_temp.put(pg_temp.path('c4'), '00000000-0000-4000-a000-00000000000c', 10);
update public.projects set status = 'archived' where id = '00000000-0000-4000-d000-0000000000f1';
set local role authenticated;
select pg_temp.login('00000000-0000-4000-a000-00000000000c');
select throws_ok($$ select public.register_file(pg_temp.path('c4')) $$, 'P0001', 'project_archived',
  'a file cannot be registered into a project archived since the upload started');
select throws_ok($$ select public.check_upload(pg_temp.path('c4')) $$, 'P0001', 'project_archived',
  'nor copied by the server (check_upload refuses an archived project)');
reset role;
update public.projects set status = 'active' where id = '00000000-0000-4000-d000-0000000000f1';
set local role authenticated;

-- Reads of registered files -------------------------------------------------------------------------
select pg_temp.login('00000000-0000-4000-a000-00000000000a');
select results_eq($$ select name from storage.objects where name in (pg_temp.path('c1'), pg_temp.path('a1')) order by name $$,
  $$ select path from slots where name in ('c1', 'a1') order by path $$, 'owner A reads both registered objects');
select results_eq($$ select file_name from public.files order by 1 $$, $$ values ('a1.pdf'), ('c1.pdf') $$,
  'owner A sees both files rows');
select pg_temp.login('00000000-0000-4000-a000-0000000000c2');
select results_eq($$ select count(*)::int from storage.objects where name in (pg_temp.path('c1'), pg_temp.path('a1')) $$,
  $$ values (2) $$, 'client G of X reads both registered objects, C''s upload included');
select pg_temp.login('00000000-0000-4000-a000-00000000000c');
select is_empty($$ select 1 from storage.objects where name in (pg_temp.path('g1'), pg_temp.path('c4')) $$,
  'unregistered objects stay unreadable after other files are registered');
select pg_temp.login('00000000-0000-4000-a000-00000000000a');
select is_empty($$ select 1 from storage.objects where bucket_id = 'uploads' $$,
  'owner A reads nothing in the uploads bucket, not even the uploads of registered files');
select pg_temp.login('00000000-0000-4000-a000-00000000000c');
select pg_temp.login('00000000-0000-4000-a000-00000000000b');
select is_empty($$ select 1 from storage.objects $$, 'B, owner of Y, reads no X object');
select is_empty($$ select 1 from public.files $$, 'B sees no X file row');
select pg_temp.login('00000000-0000-4000-a000-00000000000d');
select is_empty($$ select 1 from storage.objects $$, 'D, client of Y, reads no X object');
select pg_temp.login('00000000-0000-4000-a000-00000000000e');
select is_empty($$ select 1 from storage.objects $$, 'outsider E reads no object');
select is_empty($$ select 1 from public.files $$, 'outsider E sees no file row');
select is_empty($$ select * from private.readable_object_ids() $$, 'readable_object_ids is empty for E');
select pg_temp.login(null);
select is_empty($$ select 1 from storage.objects $$, 'a JWT with no sub reads no object');
reset role;
set local role anon;
select is_empty($$ select 1 from storage.objects $$, 'anon reads no object');
select throws_ok($$ select 1 from public.files $$, '42501', null, 'anon cannot read files');
reset role;

-- No writes to files outside the RPCs; no update of objects -----------------------------------------
set local role authenticated;
select pg_temp.login('00000000-0000-4000-a000-00000000000a');
select throws_ok(
  $$ insert into public.files (id, workspace_id, project_id, object_path, object_id, file_name, size_bytes, kind, uploaded_by)
     values ('00000000-0000-4000-e000-000000000002', '00000000-0000-4000-c000-0000000000f1',
             '00000000-0000-4000-d000-0000000000f1',
             '00000000-0000-4000-c000-0000000000f1/00000000-0000-4000-d000-0000000000f1/00000000-0000-4000-e000-000000000002',
             gen_random_uuid(), 'forged.pdf', 1, 'deliverable', '00000000-0000-4000-a000-00000000000a') $$,
  '42501', null, 'files cannot be inserted directly, even by the owner');
select throws_ok($$ update public.files set size_bytes = 0 $$, '42501', null, 'size_bytes cannot be changed');
select throws_ok($$ update public.files set kind = 'deliverable' $$, '42501', null, 'kind cannot be changed');
select is_empty($$ update storage.objects set metadata = '{"size": 0}' returning 1 $$,
  'owner A updates no object in either bucket (no update policy, so no overwrite or move)');
select pg_temp.login('00000000-0000-4000-a000-00000000000c');
select lives_ok($$ update storage.objects set owner_id = 'x' $$, 'C can run an object update with no WHERE clause');
reset role;
select results_eq(
  $$ select count(*)::int from storage.objects where owner_id = 'x' $$,
  $$ values (0) $$, 'the blanket update changed no object');

-- Deletes ---------------------------------------------------------------------------------------------
set local role authenticated;
select pg_temp.login('00000000-0000-4000-a000-00000000000c');
select is_empty($$ delete from storage.objects where name = pg_temp.path('a1') returning 1 $$,
  'client C cannot remove owner A''s deliverable');
select is_empty($$ delete from public.files where object_path = pg_temp.path('a1') returning 1 $$,
  'client C cannot delete owner A''s files row');
select pg_temp.login('00000000-0000-4000-a000-0000000000c2');
select is_empty($$ delete from storage.objects where name = pg_temp.path('c1') returning 1 $$,
  'client G cannot remove client C''s upload');
select pg_temp.login('00000000-0000-4000-a000-00000000000b');
select lives_ok($$ delete from storage.objects $$, 'B can run an object delete with no WHERE clause');
select lives_ok($$ delete from public.files $$, 'B can run a files delete with no WHERE clause');
select pg_temp.login('00000000-0000-4000-a000-00000000000c');
select lives_ok($$ delete from public.files $$, 'C can run a files delete with no WHERE clause');
reset role;
select is((select count(*)::int from public.files), 2, 'the blanket deletes removed no files row');
select is((select count(*)::int from storage.objects where bucket_id = 'deliverables'), 4,
  'the blanket delete removed no object');
set local role authenticated;
select pg_temp.login('00000000-0000-4000-a000-00000000000a');
select is_empty($$ delete from public.files where object_path = pg_temp.path('c1') returning 1 $$,
  'owner A cannot delete a files row while its object exists (the object goes first)');
select results_eq($$ delete from storage.objects where name = pg_temp.path('c1') returning bucket_id::text $$,
  $$ values ('deliverables') $$,
  'owner A removes client C''s registered file right away (no client can write its path again), and only in deliverables');
select results_eq($$ delete from public.files where object_path = pg_temp.path('c1') returning file_name $$,
  $$ values ('c1.pdf') $$, 'then deletes its row');
select is_empty($$ delete from storage.objects where name = pg_temp.path('g1') returning 1 $$,
  'owner A cannot remove an unregistered object (Storage needs it readable to remove it)');
reset role;
-- C registers another upload, then removes it.
select pg_temp.slot('c5', '00000000-0000-4000-a000-00000000000c');
reset role;
select pg_temp.put(pg_temp.path('c5'), '00000000-0000-4000-a000-00000000000c', 10);
set local role authenticated;
select pg_temp.login('00000000-0000-4000-a000-00000000000c');
select lives_ok($$ select public.register_file(pg_temp.path('c5')) $$, 'C registers c5');
select results_eq($$ delete from storage.objects where name = pg_temp.path('c5') returning name $$,
  $$ select path from slots where name = 'c5' $$, 'C removes their own registered upload right away');
select results_eq($$ delete from public.files where object_path = pg_temp.path('c5') returning file_name $$,
  $$ values ('c5.pdf') $$, 'then deletes its row');
reset role;
-- C registers c6, leaves X, and can no longer delete it; the owner still can.
select pg_temp.slot('c6', '00000000-0000-4000-a000-00000000000c');
reset role;
select pg_temp.put(pg_temp.path('c6'), '00000000-0000-4000-a000-00000000000c', 10);
set local role authenticated;
select pg_temp.login('00000000-0000-4000-a000-00000000000c');
select public.register_file(pg_temp.path('c6'));
reset role;
delete from public.workspace_members where user_id = '00000000-0000-4000-a000-00000000000c';
-- Only membership stands between C and the object.
set local role authenticated;
select pg_temp.login('00000000-0000-4000-a000-00000000000c');
select is_empty($$ delete from storage.objects where name = pg_temp.path('c6') returning 1 $$,
  'C, removed from X, cannot remove their old upload');
-- A DELETE without WHERE or RETURNING doesn't apply select policies, so the delete rules must
-- check membership themselves.
-- The object delete runs first: a files row removed first would hide the object from the helper.
select lives_ok($$ delete from storage.objects $$, 'C, removed from X, can run an object delete with no WHERE clause');
select lives_ok($$ delete from public.files $$, 'C, removed from X, can run a files delete with no WHERE clause');
reset role;
select is((select count(*)::int from public.files where object_path = pg_temp.path('c6')), 1,
  'the blanket files delete by C, removed from X, removed none of their rows while the object exists');
select is((select count(*)::int from storage.objects where bucket_id = 'deliverables' and name = pg_temp.path('c6')), 1,
  'the blanket object delete by C, removed from X, removed none of their objects');
set local role authenticated;
select pg_temp.login('00000000-0000-4000-a000-00000000000c');
select is_empty($$ select 1 from storage.objects where name = pg_temp.path('c6') $$,
  'C, removed from X, cannot read their old upload');
select is_empty($$ select 1 from public.files where uploaded_by = '00000000-0000-4000-a000-00000000000c' $$,
  'C, removed from X, cannot read their old files rows');
select is_empty($$ select * from private.open_upload_paths() $$,
  'open_upload_paths is empty for C once removed from X');
select pg_temp.login('00000000-0000-4000-a000-00000000000a');
select results_eq($$ select file_name from public.files where object_path = pg_temp.path('c6') $$,
  $$ values ('c6.pdf') $$, 'owner A still sees the upload of a client who left');
-- Even once the object is gone, the uploader who left can't delete the row (the owner can).
select pg_temp.login('00000000-0000-4000-a000-00000000000a');
select results_eq($$ delete from storage.objects where name = pg_temp.path('c6') returning name $$,
  $$ select path from slots where name = 'c6' $$, 'owner A removes the object of the client who left');
select pg_temp.login('00000000-0000-4000-a000-00000000000c');
select is_empty($$ delete from public.files where object_path = pg_temp.path('c6') returning 1 $$,
  'C, removed from X, cannot delete their old row even once its object is gone');
select lives_ok($$ delete from public.files $$, 'C, removed from X, runs a files delete with no WHERE clause');
reset role;
select is((select count(*)::int from public.files where object_path = pg_temp.path('c6')), 1,
  'the blanket delete by C, removed from X, left their row once its object is gone');
set local role authenticated;
select pg_temp.login('00000000-0000-4000-a000-00000000000c');
reset role;
select throws_ok($$ delete from public.projects where id = '00000000-0000-4000-d000-0000000000f1' $$,
  '23503', 'update or delete on table "projects" violates foreign key constraint "files_project_id_workspace_id_fkey" on table "files"',
  'a project with files cannot be deleted (its objects would be left unremovable)');
insert into public.workspace_members (workspace_id, user_id, role)
values ('00000000-0000-4000-c000-0000000000f1', '00000000-0000-4000-a000-00000000000c', 'client');

-- An object stored at a registered file's path after registration is not that file -------------
-- (only the server writes deliverables, once per slot; the id binding is the second line, ADR 0035).
select pg_temp.slot('c7', '00000000-0000-4000-a000-00000000000c');
reset role;
select pg_temp.put(pg_temp.path('c7'), '00000000-0000-4000-a000-00000000000c', 10);
set local role authenticated;
select pg_temp.login('00000000-0000-4000-a000-00000000000c');
select public.register_file(pg_temp.path('c7'));
select results_eq($$ delete from storage.objects where name = pg_temp.path('c7') returning name $$,
  $$ select path from slots where name = 'c7' $$, 'C removes their registered object');
reset role;
select pg_temp.copy(pg_temp.path('c7'), 99999);
set local role authenticated;
select pg_temp.login('00000000-0000-4000-a000-00000000000a');
select is_empty($$ select 1 from storage.objects where name = pg_temp.path('c7') $$,
  'owner A cannot read a new object stored at the registered path (it has another id)');
select pg_temp.login('00000000-0000-4000-a000-00000000000c');
select results_eq($$ delete from public.files where object_path = pg_temp.path('c7') returning file_name $$,
  $$ values ('c7.pdf') $$, 'the row is still deletable, since its registered object is gone');
reset role;
delete from storage.objects where bucket_id = 'deliverables' and name = pg_temp.path('c7');

-- Caps and quota --------------------------------------------------------------------------------------
-- G has made 1 slot (g1). 29 more this hour reach the cap of 30; one from 25 hours ago is cleared.
insert into private.upload_slots (id, workspace_id, project_id, user_id, object_path, file_name, declared_bytes, created_at, expires_at,
                                  membership_id)
  select g.id, '00000000-0000-4000-c000-0000000000f1', '00000000-0000-4000-d000-0000000000f1',
         '00000000-0000-4000-a000-0000000000c2',
         '00000000-0000-4000-c000-0000000000f1/00000000-0000-4000-d000-0000000000f1/' || g.id, 'old.pdf', 0,
         now() - g.age, now() - g.age + interval '2 hours', (select m.membership_id from public.workspace_members m where m.workspace_id = '00000000-0000-4000-c000-0000000000f1' and m.user_id = '00000000-0000-4000-a000-0000000000c2')
    from (select gen_random_uuid() id, interval '1 minute' age from generate_series(1, 28)
          union all select gen_random_uuid(), interval '25 hours') g;
set local role authenticated;
select lives_ok($$ select pg_temp.slot('g30', '00000000-0000-4000-a000-0000000000c2', 0) $$,
  'G''s 30th slot this hour is allowed');
select throws_ok($$ select pg_temp.slot('g31', '00000000-0000-4000-a000-0000000000c2', 0) $$,
  'P0001', 'hourly_upload_limit', 'G''s 31st slot this hour is refused');
reset role;
select is((select count(*)::int from private.upload_slots
            where user_id = '00000000-0000-4000-a000-0000000000c2' and created_at < now() - interval '24 hours'), 0,
  'start_upload deleted G''s slot rows older than 24 hours');
-- An old slot of another member of X goes too when anyone starts an upload in X.
insert into private.upload_slots (id, workspace_id, project_id, user_id, object_path, file_name, declared_bytes, created_at, expires_at,
                                  membership_id)
values ('00000000-0000-4000-e000-0000000000ee', '00000000-0000-4000-c000-0000000000f1', '00000000-0000-4000-d000-0000000000f1',
        '00000000-0000-4000-a000-00000000000a',
        '00000000-0000-4000-c000-0000000000f1/00000000-0000-4000-d000-0000000000f1/00000000-0000-4000-e000-0000000000ee',
        'old.pdf', 0, now() - interval '25 hours', now() - interval '23 hours', (select m.membership_id from public.workspace_members m where m.workspace_id = '00000000-0000-4000-c000-0000000000f1' and m.user_id = '00000000-0000-4000-a000-00000000000a'));
set local role authenticated;
select pg_temp.slot('c8', '00000000-0000-4000-a000-00000000000c', 0);
reset role;
select is((select count(*)::int from private.upload_slots where id = '00000000-0000-4000-e000-0000000000ee'), 0,
  'C''s start_upload in X deleted owner A''s 25-hour-old slot in X');
-- Never-registered uploads: at most 30 per user in 24 hours, open or expired. G's 30 from 3 hours
-- ago (past the hourly window) are all unregistered.
delete from private.upload_slots where user_id = '00000000-0000-4000-a000-0000000000c2';
insert into private.upload_slots (id, workspace_id, project_id, user_id, object_path, file_name, declared_bytes, created_at, expires_at,
                                  membership_id)
  select g.id, '00000000-0000-4000-c000-0000000000f1', '00000000-0000-4000-d000-0000000000f1', '00000000-0000-4000-a000-0000000000c2', '00000000-0000-4000-c000-0000000000f1/00000000-0000-4000-d000-0000000000f1/' || g.id, 'old.pdf', 0,
         now() - interval '3 hours', now() - interval '1 hour', (select m.membership_id from public.workspace_members m where m.workspace_id = '00000000-0000-4000-c000-0000000000f1' and m.user_id = '00000000-0000-4000-a000-0000000000c2')
    from (select gen_random_uuid() id from generate_series(1, 30)) g;
set local role authenticated;
select throws_ok($$ select pg_temp.slot('g40', '00000000-0000-4000-a000-0000000000c2', 0) $$,
  'P0001', 'unregistered_upload_limit', 'G''s 31st never-registered upload in 24 hours is refused');
reset role;
update private.upload_slots set registered_at = now()
 where id = (select id from private.upload_slots where user_id = '00000000-0000-4000-a000-0000000000c2' limit 1);
set local role authenticated;
select lives_ok($$ select pg_temp.slot('g41', '00000000-0000-4000-a000-0000000000c2', 0) $$,
  'with one of the 30 registered, G may start another');
reset role;
delete from private.upload_slots where user_id = '00000000-0000-4000-a000-0000000000c2';
-- Quota: X has 10 bytes registered (a1) and c6's 10. Open slots count as reserved, expired ones
-- don't. One member's open slots may hold at most half the quota, so the reservations below are
-- split between C, A and G.
update public.workspaces set storage_quota_bytes = 1000 where id = '00000000-0000-4000-c000-0000000000f1';
update private.upload_slots set expires_at = now() - interval '1 second'
 where workspace_id = '00000000-0000-4000-c000-0000000000f1' and registered_at is null;
set local role authenticated;
select lives_ok($$ select pg_temp.slot('q1', '00000000-0000-4000-a000-00000000000c', 450) $$, 'C reserves 450 bytes: 20 used + 450 of 1000');
select lives_ok($$ select pg_temp.slot('a2', '00000000-0000-4000-a000-00000000000a', 450) $$, 'A reserves 450 bytes: 20 + 450 + 450');
select throws_ok($$ select pg_temp.slot('q2', '00000000-0000-4000-a000-00000000000c', 81) $$,
  'P0001', 'quota_exceeded', 'the open slots are reserved, so 81 more bytes do not fit');
select lives_ok($$ select pg_temp.slot('q3', '00000000-0000-4000-a000-0000000000c2', 80) $$,
  '80 more bytes fit exactly (20 + 450 + 450 + 80 = 1000)');
reset role;
-- q1's object turns out bigger than declared: refused, so the reservations of others hold.
select pg_temp.put(pg_temp.path('q1'), '00000000-0000-4000-a000-00000000000c', 451);
select pg_temp.put(pg_temp.path('q3'), '00000000-0000-4000-a000-0000000000c2', 80);
set local role authenticated;
select pg_temp.login('00000000-0000-4000-a000-00000000000c');
select throws_ok($$ select public.register_file(pg_temp.path('q1')) $$, 'P0001', 'upload_larger_than_declared',
  'an object of 451 bytes cannot be registered on a 450-byte slot');
select pg_temp.login('00000000-0000-4000-a000-0000000000c2');
select lives_ok($$ select public.register_file(pg_temp.path('q3')) $$, 'q3 registers: 20 + 80 = 100');
reset role;
update storage.objects set metadata = jsonb_set(metadata, '{size}', '450')
 where bucket_id = 'deliverables' and name = pg_temp.path('q1');
-- Registering checks the stored type against the bucket's list itself: not every Storage write path
-- does (measured, ADR 0034). Exactly a listed type, nothing else.
create function pg_temp.q1_type(p_type text) returns void language sql as $$
  update storage.objects set metadata = case when p_type is null then metadata - 'mimetype'
    else jsonb_set(metadata, '{mimetype}', to_jsonb(p_type)) end
   where bucket_id = 'deliverables' and name = pg_temp.path('q1');
$$;
select pg_temp.q1_type('image/svg+xml');
set local role authenticated;
select pg_temp.login('00000000-0000-4000-a000-00000000000c');
select throws_ok($$ select public.register_file(pg_temp.path('q1')) $$, 'P0001', 'file_type_not_allowed',
  'an object declared as a type not on the bucket list cannot be registered');
reset role;
select pg_temp.q1_type('application/pdf; charset=x');
set local role authenticated;
select throws_ok($$ select public.register_file(pg_temp.path('q1')) $$, 'P0001', 'file_type_not_allowed',
  'nor a listed type with parameters');
reset role;
select pg_temp.q1_type('APPLICATION/PDF');
set local role authenticated;
select throws_ok($$ select public.register_file(pg_temp.path('q1')) $$, 'P0001', 'file_type_not_allowed',
  'nor a listed type in other case');
reset role;
select pg_temp.q1_type(null);
set local role authenticated;
select throws_ok($$ select public.register_file(pg_temp.path('q1')) $$, 'P0001', 'file_type_not_allowed',
  'nor an object with no type');
reset role;
select pg_temp.q1_type('application/pdf');
create temp table saved_types as select allowed_mime_types as t from storage.buckets where id = 'deliverables';
update storage.buckets set allowed_mime_types = null where id = 'deliverables';
set local role authenticated;
select throws_ok($$ select public.register_file(pg_temp.path('q1')) $$, 'P0001', 'bucket_misconfigured',
  'with no type list on the bucket nothing registers');
reset role;
update storage.buckets set allowed_mime_types = '{}' where id = 'deliverables';
set local role authenticated;
select throws_ok($$ select public.register_file(pg_temp.path('q1')) $$, 'P0001', 'bucket_misconfigured',
  'nor with an empty list (Storage reads it as any type)');
reset role;
update storage.buckets set allowed_mime_types = array['text/plain', null] where id = 'deliverables';
set local role authenticated;
select throws_ok($$ select public.register_file(pg_temp.path('q1')) $$, 'P0001', 'file_type_not_allowed',
  'a null on the list lets no other type through');
reset role;
select pg_temp.q1_type(null);
set local role authenticated;
select throws_ok($$ select public.register_file(pg_temp.path('q1')) $$, 'P0001', 'file_type_not_allowed',
  'nor an object with no type');
reset role;
select pg_temp.q1_type('application/pdf');
update storage.buckets set allowed_mime_types = (select t from pg_temp.saved_types) where id = 'deliverables';
-- A public bucket serves every object by path without a login, so nothing registers while one is.
update storage.buckets set public = true where id = 'deliverables';
set local role authenticated;
select throws_ok($$ select public.register_file(pg_temp.path('q1')) $$, 'P0001', 'bucket_misconfigured',
  'nothing registers while deliverables is public (say, switched in the Dashboard)');
reset role;
update storage.buckets set public = false where id = 'deliverables';
update storage.buckets set public = true where id = 'uploads';
set local role authenticated;
select throws_ok($$ select public.register_file(pg_temp.path('q1')) $$, 'P0001', 'bucket_misconfigured',
  'nor while uploads is public');
reset role;
update storage.buckets set public = false where id = 'uploads';
-- The quota was lowered after q1 started: registering checks the stored size against it.
-- 100 registered (q3) + A's open 450 (a2) + q1's stored 450 = 1000, so 999 refuses it only
-- because of q1's own size.
update public.workspaces set storage_quota_bytes = 999 where id = '00000000-0000-4000-c000-0000000000f1';
set local role authenticated;
select pg_temp.login('00000000-0000-4000-a000-00000000000c');
select throws_ok($$ select public.register_file(pg_temp.path('q1')) $$, 'P0001', 'quota_exceeded',
  'registering counts the stored size: 100 registered + 450 reserved by A + 450 stored is over 999');
reset role;
update public.workspaces set storage_quota_bytes = 1000 where id = '00000000-0000-4000-c000-0000000000f1';
set local role authenticated;
select pg_temp.login('00000000-0000-4000-a000-00000000000c');
select lives_ok($$ select public.register_file(pg_temp.path('q1')) $$, 'q1 at 450 bytes registers: 100 + 450 reserved + 450 = 1000');
select throws_ok($$ select pg_temp.slot('q4', '00000000-0000-4000-a000-00000000000c', 1) $$,
  'P0001', 'quota_exceeded', 'the workspace is full (550 registered + A''s 450 open): one more byte is refused');
select lives_ok($$ select pg_temp.slot('q5', '00000000-0000-4000-a000-00000000000c', 0) $$,
  'a 0-byte file still fits a full workspace');
reset role;
-- A removed member's open slot no longer reserves quota.
update public.workspaces set storage_quota_bytes = 1500 where id = '00000000-0000-4000-c000-0000000000f1';
set local role authenticated;
select pg_temp.slot('g2', '00000000-0000-4000-a000-0000000000c2', 500);
select throws_ok($$ select pg_temp.slot('q6', '00000000-0000-4000-a000-00000000000c', 1) $$,
  'P0001', 'quota_exceeded', 'G''s open 500-byte slot fills the 1500-byte quota');
reset role;
delete from public.workspace_members where user_id = '00000000-0000-4000-a000-0000000000c2';
set local role authenticated;
select lives_ok($$ select pg_temp.slot('q7', '00000000-0000-4000-a000-00000000000c', 500) $$,
  'once G is removed, their open slot no longer counts against the quota');
reset role;
insert into public.workspace_members (workspace_id, user_id, role)
values ('00000000-0000-4000-c000-0000000000f1', '00000000-0000-4000-a000-0000000000c2', 'client');
-- G rejoins (ADR 0033 decision 8, transition "member rejoins"): the new membership has a new
-- membership_id, so the slot G made before their removal stays dead.
select pg_temp.put(pg_temp.path('g2'), '00000000-0000-4000-a000-0000000000c2', 500);
set local role authenticated;
select pg_temp.login('00000000-0000-4000-a000-0000000000c2');
select ok(pg_temp.path('g2') not in (select private.open_upload_paths()),
  'G, back in X, gets no upload link for the slot made before their removal');
select throws_ok($$ select public.register_file(pg_temp.path('g2')) $$, '42501', 'not_allowed',
  'G, back in X, cannot register an upload made under their old membership');
reset role;
-- G's own reservation limit doesn't count the old slot either: at a 20 MiB quota half is the
-- 10 MiB size limit, and G may reserve all of it although the old 500-byte slot is unexpired.
update public.workspaces set storage_quota_bytes = 20971520 where id = '00000000-0000-4000-c000-0000000000f1';
set local role authenticated;
select lives_ok($$ select pg_temp.slot('g3', '00000000-0000-4000-a000-0000000000c2', 10485760) $$,
  'G''s slot from before their removal does not count toward G''s own reservation limit');
reset role;
update public.workspaces set storage_quota_bytes =
    (select coalesce(sum(size_bytes), 0) from public.files where workspace_id = '00000000-0000-4000-c000-0000000000f1')
  + (select coalesce(sum(s.declared_bytes), 0) from private.upload_slots s
       join public.workspace_members m on m.membership_id = s.membership_id
      where s.workspace_id = '00000000-0000-4000-c000-0000000000f1' and s.registered_at is null and s.expires_at > now())
  + 1
 where id = '00000000-0000-4000-c000-0000000000f1';
set local role authenticated;
select lives_ok($$ select pg_temp.slot('q7b', '00000000-0000-4000-a000-00000000000a', 1) $$,
  'G''s slot from before their removal reserves no quota after G rejoins (exactly 1 byte left)');
reset role;
-- One member's open slots: at most half the quota (at least one file of the size limit; ADR 0033).
-- At 100 MiB the half is 50 MiB, above the 10 MiB limit. C holds 500 bytes open (q7) and reserves
-- four more slots of 10 MiB.
update public.workspaces set storage_quota_bytes = 104857600 where id = '00000000-0000-4000-c000-0000000000f1';
set local role authenticated;
select pg_temp.slot('q9a', '00000000-0000-4000-a000-00000000000c', 10485760);
select pg_temp.slot('q9b', '00000000-0000-4000-a000-00000000000c', 10485760);
select pg_temp.slot('q9c', '00000000-0000-4000-a000-00000000000c', 10485760);
select pg_temp.slot('q9d', '00000000-0000-4000-a000-00000000000c', 10485760);
select throws_ok($$ select pg_temp.slot('q8', '00000000-0000-4000-a000-00000000000c', 10485760) $$,
  'P0001', 'member_reservation_limit', 'C may not hold more than half the quota in open slots (500 + 5 x 10 MiB > 50 MiB)');
select lives_ok($$ select pg_temp.slot('q9', '00000000-0000-4000-a000-00000000000c', 10485260) $$, 'C may hold exactly half (500 + 4 x 10 MiB + 10485260 = 50 MiB)');
select pg_temp.login('00000000-0000-4000-a000-00000000000a');
select lives_ok($$ select pg_temp.slot('a3', '00000000-0000-4000-a000-00000000000a', 500) $$,
  'the owner can still reserve while a client holds half the quota');
reset role;
-- register_file counts the other current members' open reservations too, so they still hold.
select pg_temp.put(pg_temp.path('a3'), '00000000-0000-4000-a000-00000000000a', 500);
update public.workspaces set storage_quota_bytes =
    (select sum(size_bytes) from public.files where workspace_id = '00000000-0000-4000-c000-0000000000f1')
  -- every live slot: made under a membership that still exists (G's slots from before their
  -- removal don't count, though G is a member again)
  + (select sum(s.declared_bytes) from private.upload_slots s
       join public.workspace_members m on m.membership_id = s.membership_id
      where s.workspace_id = '00000000-0000-4000-c000-0000000000f1' and s.registered_at is null and s.expires_at > now()
        and s.object_path <> pg_temp.path('a3'))
  + 499
 where id = '00000000-0000-4000-c000-0000000000f1';
set local role authenticated;
select pg_temp.login('00000000-0000-4000-a000-00000000000a');
select throws_ok($$ select public.register_file(pg_temp.path('a3')) $$, 'P0001', 'quota_exceeded',
  'registering counts the other members'' open reservations: one byte short, refused');
reset role;
update public.workspaces set storage_quota_bytes = storage_quota_bytes + 1 where id = '00000000-0000-4000-c000-0000000000f1';
set local role authenticated;
select pg_temp.login('00000000-0000-4000-a000-00000000000a');
select lives_ok($$ select public.register_file(pg_temp.path('a3')) $$,
  'with the byte back, a3 registers and every open reservation still fits');
reset role;
-- Helpers -------------------------------------------------------------------------------------------
set local role authenticated;
select pg_temp.login('00000000-0000-4000-a000-00000000000c');
select results_eq($$ select * from private.open_upload_paths() order by 1 $$,
  $$ select path from slots where name in ('q5', 'q7', 'q9', 'q9a', 'q9b', 'q9c', 'q9d') order by 1 $$,
  'open_upload_paths gives C only their open, unexpired slots');
select pg_temp.login('00000000-0000-4000-a000-00000000000a');
select results_eq($$ select * from private.deletable_object_ids() order by 1 $$,
  $$ select f.object_id from public.files f order by 1 $$,
  'deletable_object_ids gives owner A every registered file in X');
select pg_temp.login('00000000-0000-4000-a000-0000000000c2');
select results_eq($$ select * from private.deletable_object_ids() $$,
  $$ select f.object_id from public.files f where f.object_path = pg_temp.path('q3') $$,
  'deletable_object_ids gives client G only their own registered upload (q3)');
reset role;

-- A small quota: one file of the size limit is always allowed, even above half the quota.
update private.upload_slots set expires_at = now() - interval '1 second'
 where workspace_id = '00000000-0000-4000-c000-0000000000f1' and registered_at is null;
update public.workspaces set storage_quota_bytes =
  (select sum(size_bytes) from public.files where workspace_id = '00000000-0000-4000-c000-0000000000f1') + 10485760 where id = '00000000-0000-4000-c000-0000000000f1';
set local role authenticated;
select lives_ok($$ select pg_temp.slot('a4', '00000000-0000-4000-a000-00000000000a', 10485760) $$,
  'with room for exactly one 10 MiB file, the owner may reserve it, though that is over half the quota');
reset role;
-- Without the bucket's size limit start_upload stops rather than letting any size through.
update storage.buckets set file_size_limit = null where id = 'deliverables';
set local role authenticated;
select throws_ok($$ select pg_temp.slot('a5', '00000000-0000-4000-a000-00000000000a', 1) $$, 'P0001',
  'bucket_misconfigured', 'start_upload stops when the bucket has no size limit');
reset role;
update storage.buckets set file_size_limit = 10485760 where id = 'deliverables';
-- Nor when the two buckets' limits differ (the client's upload and the server's copy must meet one limit).
update storage.buckets set file_size_limit = 20971520 where id = 'uploads';
set local role authenticated;
select throws_ok($$ select pg_temp.slot('a5', '00000000-0000-4000-a000-00000000000a', 1) $$, 'P0001',
  'bucket_misconfigured', 'start_upload stops when the uploads and deliverables limits differ');
reset role;
update storage.buckets set file_size_limit = 10485760 where id = 'uploads';
-- Nor while either bucket is public.
update storage.buckets set public = true where id = 'uploads';
set local role authenticated;
select throws_ok($$ select pg_temp.slot('a5', '00000000-0000-4000-a000-00000000000a', 1) $$, 'P0001',
  'bucket_misconfigured', 'start_upload stops while uploads is public');
reset role;
update storage.buckets set public = false where id = 'uploads';
update storage.buckets set public = true where id = 'deliverables';
set local role authenticated;
select throws_ok($$ select pg_temp.slot('a5', '00000000-0000-4000-a000-00000000000a', 1) $$, 'P0001',
  'bucket_misconfigured', 'start_upload stops while deliverables is public');
reset role;
update storage.buckets set public = false where id = 'deliverables';
-- Nor without a type list on deliverables, as nothing it accepts could be registered.
create temp table saved_types_2 as select allowed_mime_types as t from storage.buckets where id = 'deliverables';
update storage.buckets set allowed_mime_types = null where id = 'deliverables';
set local role authenticated;
select throws_ok($$ select pg_temp.slot('a5', '00000000-0000-4000-a000-00000000000a', 1) $$, 'P0001',
  'bucket_misconfigured', 'start_upload stops when deliverables has no type list');
reset role;
update storage.buckets set allowed_mime_types = '{}' where id = 'deliverables';
set local role authenticated;
select throws_ok($$ select pg_temp.slot('a5', '00000000-0000-4000-a000-00000000000a', 1) $$, 'P0001',
  'bucket_misconfigured', 'nor with an empty list');
reset role;
update storage.buckets set allowed_mime_types = (select t from pg_temp.saved_types_2) where id = 'deliverables';
-- A project with upload slots can be deleted; the slot rows stay, as the caps' history, and the
-- slot can no longer be registered.
insert into public.projects (id, workspace_id, name) values ('00000000-0000-4000-d000-0000000000f9', '00000000-0000-4000-c000-0000000000f1', 'P9');
set local role authenticated;
select pg_temp.slot('p9', '00000000-0000-4000-a000-00000000000a', 0, '00000000-0000-4000-d000-0000000000f9');
select lives_ok($$ delete from public.projects where id = '00000000-0000-4000-d000-0000000000f9' $$,
  'owner A can delete a project with an open upload slot');
reset role;
select is((select count(*) from private.upload_slots where project_id = '00000000-0000-4000-d000-0000000000f9'), 1::bigint,
  'the deleted project''s slot row stays, so the caps still count it');
select pg_temp.put(pg_temp.path('p9'), '00000000-0000-4000-a000-00000000000a', 0);
set local role authenticated;
select pg_temp.login('00000000-0000-4000-a000-00000000000a');
select throws_ok($$ select public.register_file(pg_temp.path('p9')) $$, 'P0001', 'project_archived',
  'a slot whose project was deleted cannot be registered');
reset role;
-- register_file, like start_upload, counts only live slots: none of a removed member's.
update private.upload_slots set expires_at = now() - interval '1 second'
 where workspace_id = '00000000-0000-4000-c000-0000000000f1' and registered_at is null;
set local role authenticated;
select pg_temp.slot('g5', '00000000-0000-4000-a000-0000000000c2', 500);
reset role;
delete from public.workspace_members where user_id = '00000000-0000-4000-a000-0000000000c2';
update public.workspaces set storage_quota_bytes =
  (select sum(size_bytes) from public.files where workspace_id = '00000000-0000-4000-c000-0000000000f1') + 500 where id = '00000000-0000-4000-c000-0000000000f1';
set local role authenticated;
select pg_temp.slot('a6', '00000000-0000-4000-a000-00000000000a', 500);
reset role;
select pg_temp.put(pg_temp.path('a6'), '00000000-0000-4000-a000-00000000000a', 500);
set local role authenticated;
select pg_temp.login('00000000-0000-4000-a000-00000000000a');
select lives_ok($$ select public.register_file(pg_temp.path('a6')) $$,
  'registering ignores the open slot of G, removed from X: the file fills the quota exactly');
reset role;
-- A removed member gets not_allowed before any error about the slot or project, so they learn
-- nothing about a workspace they left.
update private.upload_slots set expires_at = now() - interval '1 second' where object_path = pg_temp.path('g5');
set local role authenticated;
select pg_temp.login('00000000-0000-4000-a000-0000000000c2');
select throws_ok($$ select public.register_file(pg_temp.path('g5')) $$, '42501', 'not_allowed',
  'G, removed from X, gets not_allowed for an expired slot, not upload_expired');
reset role;
-- Workspace deleted (ADR 0033 decision 8): its memberships go with it, so its slots are no longer
-- live, whatever their expiry.
insert into public.workspaces (id, name, created_by) values
  ('00000000-0000-4000-c000-0000000000f8', 'W8', '00000000-0000-4000-a000-00000000000a');
insert into public.workspace_members (workspace_id, user_id, role) values
  ('00000000-0000-4000-c000-0000000000f8', '00000000-0000-4000-a000-00000000000a', 'owner');
insert into public.projects (id, workspace_id, name) values
  ('00000000-0000-4000-d000-0000000000f8', '00000000-0000-4000-c000-0000000000f8', 'P8');
set local role authenticated;
select pg_temp.slot('w8', '00000000-0000-4000-a000-00000000000a', 1, '00000000-0000-4000-d000-0000000000f8');
reset role;
delete from public.workspaces where id = '00000000-0000-4000-c000-0000000000f8';
select ok((select not private.upload_slot_live(s) from private.upload_slots s where s.object_path = pg_temp.path('w8')),
  'once its workspace is deleted, a slot is no longer live');
set local role authenticated;
select pg_temp.login('00000000-0000-4000-a000-00000000000a');
select ok(pg_temp.path('w8') not in (select private.open_upload_paths()),
  'no upload link for a slot of a deleted workspace');
reset role;
-- Account deleted (ADR 0033, Consequences): blocked while the account has registered files; an
-- account with only upload slots goes, and its slots with it.
select throws_ok($$ delete from auth.users where id = '00000000-0000-4000-a000-00000000000c' $$, '23503', null,
  'an account with registered files cannot be deleted');
insert into auth.users (id, email, email_confirmed_at)
values ('00000000-0000-4000-a000-0000000000c3', 'h@example.test', now());
insert into public.workspace_members (workspace_id, user_id, role)
values ('00000000-0000-4000-c000-0000000000f1', '00000000-0000-4000-a000-0000000000c3', 'client');
set local role authenticated;
select pg_temp.slot('h1', '00000000-0000-4000-a000-0000000000c3', 0);
reset role;
select lives_ok($$ delete from auth.users where id = '00000000-0000-4000-a000-0000000000c3' $$,
  'an account with only upload slots can be deleted');
select is((select count(*) from private.upload_slots where user_id = '00000000-0000-4000-a000-0000000000c3'), 0::bigint,
  'the deleted account''s upload slots go with it');


select * from finish();
rollback;
