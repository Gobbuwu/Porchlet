-- M4 issue #110, ADR 0050 decisions 1 to 3, spec #104 D2 and D3: the AAL rules, seen from the API.
-- Users: O is an owner with no factor, P an owner with a verified TOTP factor (a row in
-- auth.mfa_factors), C a client with no factor, D a client with a verified factor, M a client of
-- both workspaces (the one the owners remove). WO is owned by O, WP by P; each has one active
-- project, an owner deliverable (dl), two client uploads (up, cu), a client upload being deleted
-- (dg), one approval and one invitation. Claims carry "aal": aal1 after a password, aal2 after a
-- TOTP code. The test sets the instance admin to whichever owner is under test.
--   * Owner writes (D3, T1): each fails at AAL1 and passes at AAL2, for an owner with and without
--     a factor: rename the workspace, remove a client, delete an invitation, insert, update and
--     delete a project (RLS: 0 rows, or 42501 for the insert), and the five owner branches
--     create_workspace, create_invitation, add_file, start_delete, finish_delete (P0001
--     mfa_required).
--   * A user with a verified factor at AAL1 (P and D, D2, T2): 0 rows from every table in public,
--     and every definer function in public that authenticated can run, except the two exempt
--     limiter calls, raises mfa_required.
--   * A client with no factor (C): reads and client writes work at AAL1. D at AAL2: the same.
-- Locked (ADR 0049): merged before the migration; #110's PR moves it to supabase/tests/database/
-- unchanged. The catalog side is 175_aal_catalog.test.sql.
-- Covers: public.profiles, public.workspaces, public.workspace_members, public.invitations, public.projects, public.files, public.approvals
begin;
select plan(91);

insert into auth.users (id, email, email_confirmed_at) values
  ('00000000-0000-4000-a000-000000001701', 'o@example.test', now()),
  ('00000000-0000-4000-a000-000000001702', 'p@example.test', now()),
  ('00000000-0000-4000-a000-000000001703', 'c@example.test', now()),
  ('00000000-0000-4000-a000-000000001704', 'd@example.test', now()),
  ('00000000-0000-4000-a000-000000001705', 'm@example.test', now());
insert into auth.mfa_factors (id, user_id, friendly_name, factor_type, status, created_at, updated_at) values
  ('00000000-0000-4000-b000-000000001702', '00000000-0000-4000-a000-000000001702', 'phone', 'totp', 'verified', now(), now()),
  ('00000000-0000-4000-b000-000000001704', '00000000-0000-4000-a000-000000001704', 'phone', 'totp', 'verified', now(), now());
insert into public.workspaces (id, name, created_by) values
  ('00000000-0000-4000-c000-000000001701', 'WO', '00000000-0000-4000-a000-000000001701'),
  ('00000000-0000-4000-c000-000000001702', 'WP', '00000000-0000-4000-a000-000000001702');
insert into public.workspace_members (workspace_id, user_id, role) values
  ('00000000-0000-4000-c000-000000001701', '00000000-0000-4000-a000-000000001701', 'owner'), ('00000000-0000-4000-c000-000000001701', '00000000-0000-4000-a000-000000001703', 'client'), ('00000000-0000-4000-c000-000000001701', '00000000-0000-4000-a000-000000001705', 'client'),
  ('00000000-0000-4000-c000-000000001702', '00000000-0000-4000-a000-000000001702', 'owner'), ('00000000-0000-4000-c000-000000001702', '00000000-0000-4000-a000-000000001704', 'client'), ('00000000-0000-4000-c000-000000001702', '00000000-0000-4000-a000-000000001705', 'client');
insert into public.projects (id, workspace_id, name, status) values
  ('00000000-0000-4000-d000-000000001701', '00000000-0000-4000-c000-000000001701', 'PO', 'active'),
  ('00000000-0000-4000-d000-000000001702', '00000000-0000-4000-c000-000000001702', 'PP', 'active'),
  ('00000000-0000-4000-d000-000000001703', '00000000-0000-4000-c000-000000001701', 'XO', 'active'),
  ('00000000-0000-4000-d000-000000001704', '00000000-0000-4000-c000-000000001702', 'XP', 'active');
insert into public.files (id, workspace_id, project_id, kind, name, content_type, size_bytes, state, uploaded_by) values
  ('00000000-0000-4000-f000-000000001701', '00000000-0000-4000-c000-000000001701', '00000000-0000-4000-d000-000000001701', 'deliverable', 'dl', 'text/plain', 1, 'stored', '00000000-0000-4000-a000-000000001701'),
  ('00000000-0000-4000-f000-000000001702', '00000000-0000-4000-c000-000000001701', '00000000-0000-4000-d000-000000001701', 'upload', 'up', 'text/plain', 1, 'stored', '00000000-0000-4000-a000-000000001703'),
  ('00000000-0000-4000-f000-000000001703', '00000000-0000-4000-c000-000000001701', '00000000-0000-4000-d000-000000001701', 'upload', 'dg', 'text/plain', 1, 'deleting', '00000000-0000-4000-a000-000000001703'),
  ('00000000-0000-4000-f000-000000001704', '00000000-0000-4000-c000-000000001701', '00000000-0000-4000-d000-000000001701', 'upload', 'cu', 'text/plain', 1, 'stored', '00000000-0000-4000-a000-000000001703'),
  ('00000000-0000-4000-f000-000000001705', '00000000-0000-4000-c000-000000001702', '00000000-0000-4000-d000-000000001702', 'deliverable', 'dl', 'text/plain', 1, 'stored', '00000000-0000-4000-a000-000000001702'),
  ('00000000-0000-4000-f000-000000001706', '00000000-0000-4000-c000-000000001702', '00000000-0000-4000-d000-000000001702', 'upload', 'up', 'text/plain', 1, 'stored', '00000000-0000-4000-a000-000000001704'),
  ('00000000-0000-4000-f000-000000001707', '00000000-0000-4000-c000-000000001702', '00000000-0000-4000-d000-000000001702', 'upload', 'dg', 'text/plain', 1, 'deleting', '00000000-0000-4000-a000-000000001704'),
  ('00000000-0000-4000-f000-000000001708', '00000000-0000-4000-c000-000000001702', '00000000-0000-4000-d000-000000001702', 'upload', 'cu', 'text/plain', 1, 'stored', '00000000-0000-4000-a000-000000001704');
insert into public.approvals (file_id, client_id, decision) values
  ('00000000-0000-4000-f000-000000001701', '00000000-0000-4000-a000-000000001703', 'approved'), ('00000000-0000-4000-f000-000000001705', '00000000-0000-4000-a000-000000001704', 'approved');
insert into public.invitations (workspace_id, email, token_hash, invited_by) values
  ('00000000-0000-4000-c000-000000001701', 'invitedo@example.test', decode(repeat('ab', 32), 'hex'), '00000000-0000-4000-a000-000000001701'),
  ('00000000-0000-4000-c000-000000001702', 'invitedp@example.test', decode(repeat('cd', 32), 'hex'), '00000000-0000-4000-a000-000000001702');

-- Claims the way Supabase Auth issues them: aal1 after a password, aal2 after a TOTP code.
create function pg_temp.as_user(p_uid text, p_aal text) returns void language sql as $$
  select set_config('request.jwt.claims',
    json_build_object('sub', p_uid, 'role', 'authenticated', 'aal', p_aal)::text, true);
$$;
grant execute on function pg_temp.as_user(text, text) to authenticated;

select is(
  (select count(*) from auth.mfa_factors where status = 'verified' and factor_type = 'totp' and user_id in ('00000000-0000-4000-a000-000000001702', '00000000-0000-4000-a000-000000001704')),
  2::bigint, 'P and D each have one verified TOTP factor');
select is(
  (select count(*) from auth.mfa_factors where user_id in ('00000000-0000-4000-a000-000000001701', '00000000-0000-4000-a000-000000001703', '00000000-0000-4000-a000-000000001705')),
  0::bigint, 'O, C and M have no factor');
select is(array(select tablename::text from pg_tables where schemaname = 'public' order by 1),
  array['approvals', 'files', 'invitations', 'profiles', 'projects', 'workspace_members', 'workspaces'],
  'TABLES below is every table in public (a new table must be added)');
-- ---- Owner O (no verified factor), instance admin ----
update private.instance set admin_user_id = '00000000-0000-4000-a000-000000001701';
set local role authenticated;
select pg_temp.as_user('00000000-0000-4000-a000-000000001701', 'aal1');
select is_empty($$ select t from (values ('profiles', (select count(*) from public.profiles)), ('workspaces', (select count(*) from public.workspaces)), ('workspace_members', (select count(*) from public.workspace_members)), ('invitations', (select count(*) from public.invitations)), ('projects', (select count(*) from public.projects)), ('files', (select count(*) from public.files)), ('approvals', (select count(*) from public.approvals))) v (t, c) where c = 0 $$,
  'owner O at AAL1 with no factor reads every public table');
select is_empty($$ update public.workspaces set name = 'hacked' where id = '00000000-0000-4000-c000-000000001701' returning id $$,
  'owner O at AAL1: renaming the workspace changes no row');
select is_empty($$ delete from public.workspace_members where workspace_id = '00000000-0000-4000-c000-000000001701' and user_id = '00000000-0000-4000-a000-000000001705' returning user_id $$,
  'owner O at AAL1: removing a client changes no row');
select is_empty($$ delete from public.invitations where workspace_id = '00000000-0000-4000-c000-000000001701' returning id $$,
  'owner O at AAL1: deleting an invitation changes no row');
select throws_ok($$ insert into public.projects (workspace_id, name) values ('00000000-0000-4000-c000-000000001701', 'tmp') $$, '42501', null,
  'owner O at AAL1: inserting a project is refused by RLS (42501)');
select is_empty($$ update public.projects set name = 'hacked' where id = '00000000-0000-4000-d000-000000001703' returning id $$,
  'owner O at AAL1: renaming a project changes no row');
select is_empty($$ delete from public.projects where id = '00000000-0000-4000-d000-000000001703' returning id $$,
  'owner O at AAL1: deleting a project changes no row');
select throws_ok($$ select public.create_workspace('N') $$, 'P0001', 'mfa_required',
  'owner O at AAL1: create_workspace raises mfa_required');
select throws_ok($$ select public.create_invitation('00000000-0000-4000-c000-000000001701', 'someone@example.test') $$, 'P0001', 'mfa_required',
  'owner O at AAL1: create_invitation raises mfa_required');
select throws_ok($$ select public.add_file('00000000-0000-4000-d000-000000001701', 'n.txt', 1, 'text/plain') $$, 'P0001', 'mfa_required',
  'owner O at AAL1: add_file raises mfa_required');
select throws_ok($$ select public.start_delete('00000000-0000-4000-f000-000000001702') $$, 'P0001', 'mfa_required',
  'owner O at AAL1: start_delete raises mfa_required');
select throws_ok($$ select public.finish_delete('00000000-0000-4000-f000-000000001703') $$, 'P0001', 'mfa_required',
  'owner O at AAL1: finish_delete raises mfa_required');
reset role;
select results_eq(
  $$ select w.name, (select count(*) from public.workspace_members m where m.workspace_id = w.id),
            (select count(*) from public.invitations i where i.workspace_id = w.id),
            (select string_agg(p.name, ',' order by p.name) from public.projects p where p.workspace_id = w.id),
            (select string_agg(f.name || ':' || f.state, ',' order by f.name) from public.files f where f.workspace_id = w.id),
            (select count(*) from public.workspaces x where x.created_by = '00000000-0000-4000-a000-000000001701' and x.id <> w.id)
       from public.workspaces w where w.id = '00000000-0000-4000-c000-000000001701' $$,
  $$ values ('WO'::text, 3::bigint, 1::bigint, 'PO,XO'::text, 'cu:stored,dg:deleting,dl:stored,up:stored'::text, 0::bigint) $$,
  'owner O at AAL1 changed nothing: name, members, invitation, projects, files and workspaces are as seeded');
set local role authenticated;
select pg_temp.as_user('00000000-0000-4000-a000-000000001701', 'aal2');
select is_empty($$ select t from (values ('profiles', (select count(*) from public.profiles)), ('workspaces', (select count(*) from public.workspaces)), ('workspace_members', (select count(*) from public.workspace_members)), ('invitations', (select count(*) from public.invitations)), ('projects', (select count(*) from public.projects)), ('files', (select count(*) from public.files)), ('approvals', (select count(*) from public.approvals))) v (t, c) where c = 0 $$,
  'owner O at AAL2 reads every public table');
select results_eq($$ update public.workspaces set name = 'WO renamed' where id = '00000000-0000-4000-c000-000000001701' returning name $$,
  $$ values ('WO renamed') $$,
  'owner O at AAL2 renames the workspace');
select results_eq($$ delete from public.workspace_members where workspace_id = '00000000-0000-4000-c000-000000001701' and user_id = '00000000-0000-4000-a000-000000001705' returning user_id $$,
  $$ values ('00000000-0000-4000-a000-000000001705'::uuid) $$,
  'owner O at AAL2 removes a client');
select results_eq($$ delete from public.invitations where workspace_id = '00000000-0000-4000-c000-000000001701' returning email $$,
  $$ values ('invitedo@example.test') $$,
  'owner O at AAL2 deletes an invitation');
select lives_ok($$ insert into public.projects (workspace_id, name) values ('00000000-0000-4000-c000-000000001701', 'tmp') $$,
  'owner O at AAL2 inserts a project');
select results_eq($$ update public.projects set name = 'tmp2' where workspace_id = '00000000-0000-4000-c000-000000001701' and name = 'tmp' returning name $$,
  $$ values ('tmp2') $$,
  'owner O at AAL2 updates a project');
select results_eq($$ delete from public.projects where workspace_id = '00000000-0000-4000-c000-000000001701' and name = 'tmp2' returning name $$,
  $$ values ('tmp2') $$,
  'owner O at AAL2 deletes a project');
select lives_ok($$ select public.create_workspace('NO') $$,
  'instance admin O at AAL2 creates a workspace');
select lives_ok($$ select public.create_invitation('00000000-0000-4000-c000-000000001701', 'newo@example.test') $$,
  'owner O at AAL2 creates an invitation');
select lives_ok($$ select public.add_file('00000000-0000-4000-d000-000000001701', 'n.txt', 1, 'text/plain') $$,
  'owner O at AAL2 adds a file');
select results_eq($$ select f.kind from public.files f where f.workspace_id = '00000000-0000-4000-c000-000000001701' and f.name = 'n.txt' $$,
  $$ values ('deliverable') $$,
  'owner O''s file is a deliverable');
select results_eq($$ select public.start_delete('00000000-0000-4000-f000-000000001702') $$,
  $$ select f.object_path from public.files f where f.id = '00000000-0000-4000-f000-000000001702' $$,
  'owner O at AAL2 starts deleting a client''s file');
select lives_ok($$ select public.finish_delete('00000000-0000-4000-f000-000000001703') $$,
  'owner O at AAL2 finishes deleting a file');
select is_empty($$ select 1 from public.files f where f.id = '00000000-0000-4000-f000-000000001703' $$,
  'owner O: the finished delete removed the row');
reset role;
-- ---- Owner P (a verified factor), instance admin ----
update private.instance set admin_user_id = '00000000-0000-4000-a000-000000001702';
set local role authenticated;
select pg_temp.as_user('00000000-0000-4000-a000-000000001702', 'aal1');
select is_empty($$ select t from (values ('profiles', (select count(*) from public.profiles)), ('workspaces', (select count(*) from public.workspaces)), ('workspace_members', (select count(*) from public.workspace_members)), ('invitations', (select count(*) from public.invitations)), ('projects', (select count(*) from public.projects)), ('files', (select count(*) from public.files)), ('approvals', (select count(*) from public.approvals))) v (t, c) where c > 0 $$,
  'owner P at AAL1 with a verified factor reads 0 rows of every public table');
select is_empty($$ update public.workspaces set name = 'hacked' where id = '00000000-0000-4000-c000-000000001702' returning id $$,
  'owner P at AAL1: renaming the workspace changes no row');
select is_empty($$ delete from public.workspace_members where workspace_id = '00000000-0000-4000-c000-000000001702' and user_id = '00000000-0000-4000-a000-000000001705' returning user_id $$,
  'owner P at AAL1: removing a client changes no row');
select is_empty($$ delete from public.invitations where workspace_id = '00000000-0000-4000-c000-000000001702' returning id $$,
  'owner P at AAL1: deleting an invitation changes no row');
select throws_ok($$ insert into public.projects (workspace_id, name) values ('00000000-0000-4000-c000-000000001702', 'tmp') $$, '42501', null,
  'owner P at AAL1: inserting a project is refused by RLS (42501)');
select is_empty($$ update public.projects set name = 'hacked' where id = '00000000-0000-4000-d000-000000001704' returning id $$,
  'owner P at AAL1: renaming a project changes no row');
select is_empty($$ delete from public.projects where id = '00000000-0000-4000-d000-000000001704' returning id $$,
  'owner P at AAL1: deleting a project changes no row');
select throws_ok($$ select public.create_workspace('N') $$, 'P0001', 'mfa_required',
  'owner P at AAL1: create_workspace raises mfa_required');
select throws_ok($$ select public.create_invitation('00000000-0000-4000-c000-000000001702', 'someone@example.test') $$, 'P0001', 'mfa_required',
  'owner P at AAL1: create_invitation raises mfa_required');
select throws_ok($$ select public.accept_invitation('not-a-token') $$, 'P0001', 'mfa_required',
  'owner P at AAL1: accept_invitation raises mfa_required');
select throws_ok($$ select public.list_workspace_members('00000000-0000-4000-c000-000000001702') $$, 'P0001', 'mfa_required',
  'owner P at AAL1: list_workspace_members raises mfa_required');
select throws_ok($$ select public.is_instance_admin() $$, 'P0001', 'mfa_required',
  'owner P at AAL1: is_instance_admin raises mfa_required');
select throws_ok($$ select public.clear_unconfirmed_signup('00000000-0000-4000-f000-000000001705') $$, 'P0001', 'mfa_required',
  'owner P at AAL1: clear_unconfirmed_signup raises mfa_required');
select throws_ok($$ select public.add_file('00000000-0000-4000-d000-000000001702', 'n.txt', 1, 'text/plain') $$, 'P0001', 'mfa_required',
  'owner P at AAL1: add_file raises mfa_required');
select throws_ok($$ select public.finish_upload('00000000-0000-4000-f000-000000001705') $$, 'P0001', 'mfa_required',
  'owner P at AAL1: finish_upload raises mfa_required');
select throws_ok($$ select public.start_delete('00000000-0000-4000-f000-000000001706') $$, 'P0001', 'mfa_required',
  'owner P at AAL1: start_delete raises mfa_required');
select throws_ok($$ select public.finish_delete('00000000-0000-4000-f000-000000001707') $$, 'P0001', 'mfa_required',
  'owner P at AAL1: finish_delete raises mfa_required');
select throws_ok($$ select public.set_approval('00000000-0000-4000-f000-000000001705', 'approved', null) $$, 'P0001', 'mfa_required',
  'owner P at AAL1: set_approval raises mfa_required');
reset role;
select results_eq(
  $$ select w.name, (select count(*) from public.workspace_members m where m.workspace_id = w.id),
            (select count(*) from public.invitations i where i.workspace_id = w.id),
            (select string_agg(p.name, ',' order by p.name) from public.projects p where p.workspace_id = w.id),
            (select string_agg(f.name || ':' || f.state, ',' order by f.name) from public.files f where f.workspace_id = w.id),
            (select count(*) from public.workspaces x where x.created_by = '00000000-0000-4000-a000-000000001702' and x.id <> w.id)
       from public.workspaces w where w.id = '00000000-0000-4000-c000-000000001702' $$,
  $$ values ('WP'::text, 3::bigint, 1::bigint, 'PP,XP'::text, 'cu:stored,dg:deleting,dl:stored,up:stored'::text, 0::bigint) $$,
  'owner P at AAL1 changed nothing: name, members, invitation, projects, files and workspaces are as seeded');
set local role authenticated;
select pg_temp.as_user('00000000-0000-4000-a000-000000001702', 'aal2');
select is_empty($$ select t from (values ('profiles', (select count(*) from public.profiles)), ('workspaces', (select count(*) from public.workspaces)), ('workspace_members', (select count(*) from public.workspace_members)), ('invitations', (select count(*) from public.invitations)), ('projects', (select count(*) from public.projects)), ('files', (select count(*) from public.files)), ('approvals', (select count(*) from public.approvals))) v (t, c) where c = 0 $$,
  'owner P at AAL2 reads every public table');
select results_eq($$ update public.workspaces set name = 'WP renamed' where id = '00000000-0000-4000-c000-000000001702' returning name $$,
  $$ values ('WP renamed') $$,
  'owner P at AAL2 renames the workspace');
select results_eq($$ delete from public.workspace_members where workspace_id = '00000000-0000-4000-c000-000000001702' and user_id = '00000000-0000-4000-a000-000000001705' returning user_id $$,
  $$ values ('00000000-0000-4000-a000-000000001705'::uuid) $$,
  'owner P at AAL2 removes a client');
select results_eq($$ delete from public.invitations where workspace_id = '00000000-0000-4000-c000-000000001702' returning email $$,
  $$ values ('invitedp@example.test') $$,
  'owner P at AAL2 deletes an invitation');
select lives_ok($$ insert into public.projects (workspace_id, name) values ('00000000-0000-4000-c000-000000001702', 'tmp') $$,
  'owner P at AAL2 inserts a project');
select results_eq($$ update public.projects set name = 'tmp2' where workspace_id = '00000000-0000-4000-c000-000000001702' and name = 'tmp' returning name $$,
  $$ values ('tmp2') $$,
  'owner P at AAL2 updates a project');
select results_eq($$ delete from public.projects where workspace_id = '00000000-0000-4000-c000-000000001702' and name = 'tmp2' returning name $$,
  $$ values ('tmp2') $$,
  'owner P at AAL2 deletes a project');
select lives_ok($$ select public.create_workspace('NP') $$,
  'instance admin P at AAL2 creates a workspace');
select lives_ok($$ select public.create_invitation('00000000-0000-4000-c000-000000001702', 'newp@example.test') $$,
  'owner P at AAL2 creates an invitation');
select lives_ok($$ select public.add_file('00000000-0000-4000-d000-000000001702', 'n.txt', 1, 'text/plain') $$,
  'owner P at AAL2 adds a file');
select results_eq($$ select f.kind from public.files f where f.workspace_id = '00000000-0000-4000-c000-000000001702' and f.name = 'n.txt' $$,
  $$ values ('deliverable') $$,
  'owner P''s file is a deliverable');
select results_eq($$ select public.start_delete('00000000-0000-4000-f000-000000001706') $$,
  $$ select f.object_path from public.files f where f.id = '00000000-0000-4000-f000-000000001706' $$,
  'owner P at AAL2 starts deleting a client''s file');
select lives_ok($$ select public.finish_delete('00000000-0000-4000-f000-000000001707') $$,
  'owner P at AAL2 finishes deleting a file');
select is_empty($$ select 1 from public.files f where f.id = '00000000-0000-4000-f000-000000001707' $$,
  'owner P: the finished delete removed the row');
reset role;
-- ---- Client C (no verified factor) ----
set local role authenticated;
select pg_temp.as_user('00000000-0000-4000-a000-000000001703', 'aal1');
select is_empty($$ select t from (values ('profiles', (select count(*) from public.profiles)), ('workspaces', (select count(*) from public.workspaces)), ('workspace_members', (select count(*) from public.workspace_members)), ('projects', (select count(*) from public.projects)), ('files', (select count(*) from public.files)), ('approvals', (select count(*) from public.approvals))) v (t, c) where c = 0 $$,
  'client C at AAL1 with no factor reads the rows of their workspace');
select lives_ok($$ select public.add_file('00000000-0000-4000-d000-000000001701', 'c.txt', 1, 'text/plain') $$,
  'client C at AAL1 uploads a file (add_file)');
select results_eq($$ select f.kind from public.files f where f.workspace_id = '00000000-0000-4000-c000-000000001701' and f.name = 'c.txt' $$,
  $$ values ('upload') $$,
  'client C''s file is an upload');
select lives_ok($$ select public.set_approval('00000000-0000-4000-f000-000000001701', 'changes_requested', 'later') $$,
  'client C at AAL1 records a decision (set_approval)');
select results_eq($$ select a.decision from public.approvals a where a.file_id = '00000000-0000-4000-f000-000000001701' and a.client_id = '00000000-0000-4000-a000-000000001703' $$,
  $$ values ('changes_requested') $$,
  'client C''s decision was recorded');
select results_eq($$ select public.start_delete('00000000-0000-4000-f000-000000001704') $$,
  $$ select f.object_path from public.files f where f.id = '00000000-0000-4000-f000-000000001704' $$,
  'client C at AAL1 starts deleting their own file');
select lives_ok($$ select public.finish_delete('00000000-0000-4000-f000-000000001704') $$,
  'client C at AAL1 finishes deleting their own file');
select is_empty($$ select 1 from public.files f where f.id = '00000000-0000-4000-f000-000000001704' $$,
  'client C: the file is gone');
reset role;
-- ---- Client D (a verified factor) ----
set local role authenticated;
select pg_temp.as_user('00000000-0000-4000-a000-000000001704', 'aal1');
select is_empty($$ select t from (values ('profiles', (select count(*) from public.profiles)), ('workspaces', (select count(*) from public.workspaces)), ('workspace_members', (select count(*) from public.workspace_members)), ('invitations', (select count(*) from public.invitations)), ('projects', (select count(*) from public.projects)), ('files', (select count(*) from public.files)), ('approvals', (select count(*) from public.approvals))) v (t, c) where c > 0 $$,
  'client D at AAL1 with a verified factor reads 0 rows of every public table');
select throws_ok($$ select public.create_workspace('N') $$, 'P0001', 'mfa_required',
  'client D at AAL1 with a verified factor: create_workspace raises mfa_required');
select throws_ok($$ select public.create_invitation('00000000-0000-4000-c000-000000001702', 'someone@example.test') $$, 'P0001', 'mfa_required',
  'client D at AAL1 with a verified factor: create_invitation raises mfa_required');
select throws_ok($$ select public.accept_invitation('not-a-token') $$, 'P0001', 'mfa_required',
  'client D at AAL1 with a verified factor: accept_invitation raises mfa_required');
select throws_ok($$ select public.list_workspace_members('00000000-0000-4000-c000-000000001702') $$, 'P0001', 'mfa_required',
  'client D at AAL1 with a verified factor: list_workspace_members raises mfa_required');
select throws_ok($$ select public.is_instance_admin() $$, 'P0001', 'mfa_required',
  'client D at AAL1 with a verified factor: is_instance_admin raises mfa_required');
select throws_ok($$ select public.clear_unconfirmed_signup('00000000-0000-4000-f000-000000001705') $$, 'P0001', 'mfa_required',
  'client D at AAL1 with a verified factor: clear_unconfirmed_signup raises mfa_required');
select throws_ok($$ select public.add_file('00000000-0000-4000-d000-000000001702', 'n.txt', 1, 'text/plain') $$, 'P0001', 'mfa_required',
  'client D at AAL1 with a verified factor: add_file raises mfa_required');
select throws_ok($$ select public.finish_upload('00000000-0000-4000-f000-000000001705') $$, 'P0001', 'mfa_required',
  'client D at AAL1 with a verified factor: finish_upload raises mfa_required');
select throws_ok($$ select public.start_delete('00000000-0000-4000-f000-000000001705') $$, 'P0001', 'mfa_required',
  'client D at AAL1 with a verified factor: start_delete raises mfa_required');
select throws_ok($$ select public.finish_delete('00000000-0000-4000-f000-000000001705') $$, 'P0001', 'mfa_required',
  'client D at AAL1 with a verified factor: finish_delete raises mfa_required');
select throws_ok($$ select public.set_approval('00000000-0000-4000-f000-000000001705', 'approved', null) $$, 'P0001', 'mfa_required',
  'client D at AAL1 with a verified factor: set_approval raises mfa_required');
select pg_temp.as_user('00000000-0000-4000-a000-000000001704', 'aal2');
select is_empty($$ select t from (values ('profiles', (select count(*) from public.profiles)), ('workspaces', (select count(*) from public.workspaces)), ('workspace_members', (select count(*) from public.workspace_members)), ('projects', (select count(*) from public.projects)), ('files', (select count(*) from public.files)), ('approvals', (select count(*) from public.approvals))) v (t, c) where c = 0 $$,
  'client D at AAL2 reads the rows of their workspace');
select lives_ok($$ select public.add_file('00000000-0000-4000-d000-000000001702', 'c.txt', 1, 'text/plain') $$,
  'client D at AAL2 uploads a file (add_file)');
select results_eq($$ select f.kind from public.files f where f.workspace_id = '00000000-0000-4000-c000-000000001702' and f.name = 'c.txt' $$,
  $$ values ('upload') $$,
  'client D''s file is an upload');
select lives_ok($$ select public.set_approval('00000000-0000-4000-f000-000000001705', 'changes_requested', 'later') $$,
  'client D at AAL2 records a decision (set_approval)');
select results_eq($$ select a.decision from public.approvals a where a.file_id = '00000000-0000-4000-f000-000000001705' and a.client_id = '00000000-0000-4000-a000-000000001704' $$,
  $$ values ('changes_requested') $$,
  'client D''s decision was recorded');
select results_eq($$ select public.start_delete('00000000-0000-4000-f000-000000001708') $$,
  $$ select f.object_path from public.files f where f.id = '00000000-0000-4000-f000-000000001708' $$,
  'client D at AAL2 starts deleting their own file');
select lives_ok($$ select public.finish_delete('00000000-0000-4000-f000-000000001708') $$,
  'client D at AAL2 finishes deleting their own file');
select is_empty($$ select 1 from public.files f where f.id = '00000000-0000-4000-f000-000000001708' $$,
  'client D: the file is gone');
reset role;

select * from finish();
rollback;
