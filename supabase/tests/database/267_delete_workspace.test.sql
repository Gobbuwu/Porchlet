-- Issue #267, spec #260 US7, D7 (threats W1, W2, W6): public.delete_workspace(uuid, text) returns void,
-- seen from the API. O owns WA (with a client C, a project, an open and an accepted invitation, and a
-- stored file) and WB (empty). S is in no workspace. "aal" is aal1 after a password, aal2 after a code.
--   * W1: a client, a stranger and a signed-out caller get not_allowed (42501), as for an unknown id.
--   * W2: an owner at AAL1 gets mfa_required (P0001).
--   * W6: a name that is not the workspace's gets workspace_name_mismatch (P0001), before anything
--     about its files is said: the app deletes the files only after workspace_has_files.
--   * A workspace with any file row gets workspace_has_files (P0001). A refusal deletes nothing.
--   * With no file left it goes, with its members, invitations and projects; WB is untouched.
--   * A page shows a run of spaces, or a no-break space, as one space, so that is how the name is typed.
--   * AC4: an owner of nothing any more can delete their account.
-- Locked (ADR 0049): the code PR moves it to supabase/tests/database/ unchanged. The races are in
-- supabase/tests/locked/race/267_delete_workspace.sh.
begin;
select plan(20);

insert into auth.users (id, email, email_confirmed_at) values
  ('00000000-0000-4000-a000-000000002671', 'o267@example.test', now()),
  ('00000000-0000-4000-a000-000000002672', 'c267@example.test', now()),
  ('00000000-0000-4000-a000-000000002673', 's267@example.test', now());
insert into public.workspaces (id, name, created_by) values
  ('00000000-0000-4000-c000-000000002671', 'Acme site', '00000000-0000-4000-a000-000000002671'),
  ('00000000-0000-4000-c000-000000002672', U&'Other  big\00A0one', '00000000-0000-4000-a000-000000002671');
insert into public.workspace_members (workspace_id, user_id, role) values
  ('00000000-0000-4000-c000-000000002671', '00000000-0000-4000-a000-000000002671', 'owner'),
  ('00000000-0000-4000-c000-000000002671', '00000000-0000-4000-a000-000000002672', 'client'),
  ('00000000-0000-4000-c000-000000002672', '00000000-0000-4000-a000-000000002671', 'owner');
insert into public.projects (id, workspace_id, name) values
  ('00000000-0000-4000-d000-000000002671', '00000000-0000-4000-c000-000000002671', 'P');
insert into public.files (id, workspace_id, project_id, kind, name, content_type, size_bytes, state, uploaded_by) values
  ('00000000-0000-4000-f000-000000002671', '00000000-0000-4000-c000-000000002671', '00000000-0000-4000-d000-000000002671',
   'upload', 'f', 'text/plain', 1, 'stored', '00000000-0000-4000-a000-000000002672');
insert into public.invitations (workspace_id, email, token_hash, invited_by, accepted_at) values
  ('00000000-0000-4000-c000-000000002671', 'open267@example.test', decode(repeat('a1', 32), 'hex'), '00000000-0000-4000-a000-000000002671', null),
  ('00000000-0000-4000-c000-000000002671', 'c267@example.test', decode(repeat('a2', 32), 'hex'), '00000000-0000-4000-a000-000000002671', now());

create function pg_temp.as_user(p_uid text, p_aal text) returns void language sql as $$
  select set_config('request.jwt.claims',
    json_build_object('sub', p_uid, 'role', 'authenticated', 'aal', p_aal)::text, true);
$$;
grant execute on function pg_temp.as_user(text, text) to authenticated;

select has_function('public', 'delete_workspace', array['uuid', 'text'], 'public.delete_workspace(uuid, text) exists');
select is(
  (select p.prosecdef and p.proconfig is not distinct from array['search_path=""']
     from pg_proc p where p.oid = to_regprocedure('public.delete_workspace(uuid,text)')),
  true, 'it is security definer with search_path pinned to empty');
select is(has_function_privilege('anon', to_regprocedure('public.delete_workspace(uuid,text)'), 'execute'), false,
  'a signed-out caller can''t execute it');
select is(has_table_privilege('authenticated', 'public.workspaces', 'delete')
       or to_regprocedure('public.delete_workspace(uuid,text)') is null, false,
  'it is the only way: authenticated still has no delete grant on workspaces');

set local role authenticated;
-- W1
select pg_temp.as_user('00000000-0000-4000-a000-000000002672', 'aal2');
select throws_ok($$ select public.delete_workspace('00000000-0000-4000-c000-000000002671', 'Acme site') $$, '42501', 'not_allowed', 'a client can''t');
select pg_temp.as_user('00000000-0000-4000-a000-000000002673', 'aal2');
select throws_ok($$ select public.delete_workspace('00000000-0000-4000-c000-000000002671', 'Acme site') $$, '42501', 'not_allowed', 'a stranger can''t');
select throws_ok($$ select public.delete_workspace('00000000-0000-4000-c000-000000002679', 'Acme site') $$, '42501', 'not_allowed', 'an unknown workspace gets the same answer');
select throws_ok($$ select public.delete_workspace(null, 'Acme site') $$, '42501', 'not_allowed', 'so does a null one');
-- W2
select pg_temp.as_user('00000000-0000-4000-a000-000000002671', 'aal1');
select throws_ok($$ select public.delete_workspace('00000000-0000-4000-c000-000000002671', 'Acme site') $$, 'P0001', 'mfa_required', 'an owner at AAL1 can''t');
-- W6
select pg_temp.as_user('00000000-0000-4000-a000-000000002671', 'aal2');
select throws_ok($$ select public.delete_workspace('00000000-0000-4000-c000-000000002671', 'acme site') $$, 'P0001', 'workspace_name_mismatch', 'a wrong name is refused, though there are files');
select throws_ok($$ select public.delete_workspace('00000000-0000-4000-c000-000000002671', null) $$, 'P0001', 'workspace_name_mismatch', 'a null name is refused');
select throws_ok($$ select public.delete_workspace('00000000-0000-4000-c000-000000002671', 'Acme site') $$, 'P0001', 'workspace_has_files', 'the right name is refused while a file row is left');
reset role;
select results_eq(
  $$ select (select count(*) from public.workspaces where id = '00000000-0000-4000-c000-000000002671'),
            (select count(*) from public.workspace_members where workspace_id = '00000000-0000-4000-c000-000000002671'),
            (select count(*) from public.invitations where workspace_id = '00000000-0000-4000-c000-000000002671'),
            (select count(*) from public.files where workspace_id = '00000000-0000-4000-c000-000000002671') $$,
  $$ values (1::bigint, 2::bigint, 2::bigint, 1::bigint) $$, 'the refusals deleted nothing');

delete from public.files where id = '00000000-0000-4000-f000-000000002671';
set local role authenticated;
select lives_ok($$ select public.delete_workspace('00000000-0000-4000-c000-000000002671', 'Acme site') $$, 'the owner at AAL2, with the name and no file left, deletes it');
reset role;
select is_empty(
  $$ select 'w' from public.workspaces where id = '00000000-0000-4000-c000-000000002671'
     union all select 'm' from public.workspace_members where workspace_id = '00000000-0000-4000-c000-000000002671'
     union all select 'i' from public.invitations where workspace_id = '00000000-0000-4000-c000-000000002671'
     union all select 'p' from public.projects where workspace_id = '00000000-0000-4000-c000-000000002671' $$,
  'the workspace, members, invitations and projects are gone');
select results_eq(
  $$ select (select count(*) from public.workspace_members where workspace_id = '00000000-0000-4000-c000-000000002672'),
            (select count(*) from auth.users where id = '00000000-0000-4000-a000-000000002672') $$,
  $$ values (1::bigint, 1::bigint) $$, 'the other workspace and the client''s account are untouched');

-- AC4
insert into private.identity_checks (user_id, session_id) values ('00000000-0000-4000-a000-000000002671', gen_random_uuid()); -- the password check that delete_account uses up (ADR 0072)
set local role authenticated;
select throws_ok($$ select public.delete_account() $$, 'P0001', 'owns_workspace', 'while they own another workspace, the owner can''t delete their account');
select lives_ok($$ select public.delete_workspace('00000000-0000-4000-c000-000000002672', 'Other big one') $$, 'a name typed as a page shows it, runs of spaces as one, is the right name');
select lives_ok($$ select public.delete_account() $$, 'after the last one, they can');
reset role;
select is_empty($$ select 1 from auth.users where id = '00000000-0000-4000-a000-000000002671' $$, 'and the account is gone');

select * from finish();
rollback;
