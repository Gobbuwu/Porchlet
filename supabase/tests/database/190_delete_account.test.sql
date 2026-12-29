-- M4 issue #115, ADR 0052, spec #104 D9, US10, US11, T3 and T10: public.delete_account() returns void,
-- seen from the API. Users: O owns WO (no factor), ADM is the instance admin and owns nothing, C and
-- X are clients of WO with no factor, D is a client of WO with a verified TOTP factor (a row in
-- auth.mfa_factors). WX was created by C (a former owner who left, set up directly) and has an
-- invitation sent by C. WO holds O's deliverable dl, uploads by C (c-up1, c-up2), D (d-up) and X
-- (x-up), and approvals of dl by C, D and X. Claims carry "aal": aal1 after a password, aal2 after
-- a TOTP code (ADR 0050).
--   * AC2 (US11, D9): an owner answers owns_workspace (P0001), the instance admin is_instance_admin
--     (P0001), an enrolled user at AAL1 mfa_required (P0001); a refusal deletes nothing.
--   * AC1 (D9): a client with no factor deletes their account at AAL1, an enrolled client at AAL2:
--     the user, profile and memberships go; their files and approvals stay with a null uploader and
--     a null client, decisions and comments intact; workspaces.created_by and invitations.invited_by
--     become null; other users' rows are untouched; two decisions with a null client can sit on one
--     file, and another client can still change their own decision; the owner still reads the rows
--     (the app shows "a former member"); the deleted user's old claims see nothing.
--   * Catalog (ADR 0052 decision 1): the four references to auth.users are nullable and set null.
-- Locked (ADR 0049): merged before the migration; #115's PR moves it to supabase/tests/database/
-- unchanged. The race row (AC5) is in supabase/tests/locked/race/190_delete_account.sh.
-- Covers: public.profiles, public.workspaces, public.workspace_members, public.invitations, public.files, public.approvals
begin;
select plan(22);

insert into auth.users (id, email, email_confirmed_at) values
  ('00000000-0000-4000-a000-000000001901', 'o@example.test', now()),
  ('00000000-0000-4000-a000-000000001902', 'adm@example.test', now()),
  ('00000000-0000-4000-a000-000000001903', 'c@example.test', now()),
  ('00000000-0000-4000-a000-000000001904', 'd@example.test', now()),
  ('00000000-0000-4000-a000-000000001905', 'x@example.test', now());
insert into auth.mfa_factors (id, user_id, friendly_name, factor_type, status, created_at, updated_at) values
  ('00000000-0000-4000-b000-000000001904', '00000000-0000-4000-a000-000000001904', 'phone', 'totp', 'verified', now(), now());
insert into public.workspaces (id, name, created_by) values
  ('00000000-0000-4000-c000-000000001901', 'WO', '00000000-0000-4000-a000-000000001901'),
  ('00000000-0000-4000-c000-000000001902', 'WX', '00000000-0000-4000-a000-000000001903');
insert into public.workspace_members (workspace_id, user_id, role) values
  ('00000000-0000-4000-c000-000000001901', '00000000-0000-4000-a000-000000001901', 'owner'),
  ('00000000-0000-4000-c000-000000001901', '00000000-0000-4000-a000-000000001903', 'client'),
  ('00000000-0000-4000-c000-000000001901', '00000000-0000-4000-a000-000000001904', 'client'),
  ('00000000-0000-4000-c000-000000001901', '00000000-0000-4000-a000-000000001905', 'client'),
  ('00000000-0000-4000-c000-000000001902', '00000000-0000-4000-a000-000000001901', 'owner');
insert into public.projects (id, workspace_id, name, status) values
  ('00000000-0000-4000-d000-000000001901', '00000000-0000-4000-c000-000000001901', 'PO', 'active');
insert into public.files (id, workspace_id, project_id, kind, name, content_type, size_bytes, state, uploaded_by) values
  ('00000000-0000-4000-f000-000000001901', '00000000-0000-4000-c000-000000001901', '00000000-0000-4000-d000-000000001901', 'deliverable', 'dl', 'text/plain', 1, 'stored', '00000000-0000-4000-a000-000000001901'),
  ('00000000-0000-4000-f000-000000001902', '00000000-0000-4000-c000-000000001901', '00000000-0000-4000-d000-000000001901', 'upload', 'c-up1', 'text/plain', 1, 'stored', '00000000-0000-4000-a000-000000001903'),
  ('00000000-0000-4000-f000-000000001903', '00000000-0000-4000-c000-000000001901', '00000000-0000-4000-d000-000000001901', 'upload', 'c-up2', 'text/plain', 1, 'stored', '00000000-0000-4000-a000-000000001903'),
  ('00000000-0000-4000-f000-000000001904', '00000000-0000-4000-c000-000000001901', '00000000-0000-4000-d000-000000001901', 'upload', 'd-up', 'text/plain', 1, 'stored', '00000000-0000-4000-a000-000000001904'),
  ('00000000-0000-4000-f000-000000001905', '00000000-0000-4000-c000-000000001901', '00000000-0000-4000-d000-000000001901', 'upload', 'x-up', 'text/plain', 1, 'stored', '00000000-0000-4000-a000-000000001905');
insert into public.approvals (file_id, client_id, decision, comment) values
  ('00000000-0000-4000-f000-000000001901', '00000000-0000-4000-a000-000000001903', 'approved', 'looks good'),
  ('00000000-0000-4000-f000-000000001901', '00000000-0000-4000-a000-000000001904', 'changes_requested', 'fix the title'),
  ('00000000-0000-4000-f000-000000001901', '00000000-0000-4000-a000-000000001905', 'approved', null);
insert into public.invitations (workspace_id, email, token_hash, invited_by) values
  ('00000000-0000-4000-c000-000000001902', 'invited@example.test', decode(repeat('ab', 32), 'hex'), '00000000-0000-4000-a000-000000001903');
update private.instance set admin_user_id = '00000000-0000-4000-a000-000000001902';

create function pg_temp.as_user(p_uid text, p_aal text) returns void language sql as $$
  select set_config('request.jwt.claims',
    json_build_object('sub', p_uid, 'role', 'authenticated', 'aal', p_aal)::text, true);
$$;
grant execute on function pg_temp.as_user(text, text) to authenticated;

select has_function('public', 'delete_account', array[]::name[], 'public.delete_account() exists');
select is(
  (select string_agg(c.relname || '.' || a.attname || ' notnull=' || a.attnotnull::text || ' ondelete=' || k.confdeltype::text, ', ' order by c.relname, a.attname)
     from pg_constraint k
     join pg_class c on c.oid = k.conrelid
     join pg_namespace n on n.oid = c.relnamespace
     join pg_attribute a on a.attrelid = k.conrelid and a.attnum = k.conkey[1]
    where k.contype = 'f' and k.confrelid = 'auth.users'::regclass and n.nspname = 'public'
      and (c.relname, a.attname) in (('approvals', 'client_id'), ('files', 'uploaded_by'),
                                     ('invitations', 'invited_by'), ('workspaces', 'created_by'))),
  'approvals.client_id notnull=false ondelete=n, files.uploaded_by notnull=false ondelete=n, invitations.invited_by notnull=false ondelete=n, workspaces.created_by notnull=false ondelete=n',
  'approvals.client_id, files.uploaded_by, invitations.invited_by and workspaces.created_by are nullable and on delete set null');

-- ---- AC2: refusals delete nothing ----
set local role authenticated;
select pg_temp.as_user('00000000-0000-4000-a000-000000001901', 'aal2');
select throws_ok($$ select public.delete_account() $$, 'P0001', 'owns_workspace', 'an owner cannot delete their account: owns_workspace');
select pg_temp.as_user('00000000-0000-4000-a000-000000001902', 'aal2');
select throws_ok($$ select public.delete_account() $$, 'P0001', 'is_instance_admin', 'the instance admin cannot delete their account: is_instance_admin');
select pg_temp.as_user('00000000-0000-4000-a000-000000001904', 'aal1');
select throws_ok($$ select public.delete_account() $$, 'P0001', 'mfa_required', 'an enrolled client at AAL1 cannot delete their account: mfa_required');
reset role;
select results_eq(
  $$ select (select count(*) from auth.users where id::text like '00000000-0000-4000-a000-0000000019%'),
            (select count(*) from public.workspace_members where workspace_id = '00000000-0000-4000-c000-000000001901'),
            (select count(*) from public.files where workspace_id = '00000000-0000-4000-c000-000000001901'),
            (select count(*) from public.approvals where file_id = '00000000-0000-4000-f000-000000001901' and client_id is not null) $$,
  $$ values (5::bigint, 4::bigint, 5::bigint, 3::bigint) $$,
  'after the three refusals every user, membership, file and decision is still there');

-- ---- AC1: a client with no factor deletes their account at AAL1 ----
insert into private.identity_checks (user_id, session_id) values ('00000000-0000-4000-a000-000000001903', gen_random_uuid()); -- the password check that delete_account uses up (ADR 0072)
insert into private.identity_checks (user_id, session_id) values ('00000000-0000-4000-a000-000000001904', gen_random_uuid()); -- the password check that delete_account uses up (ADR 0072)
set local role authenticated;
select pg_temp.as_user('00000000-0000-4000-a000-000000001903', 'aal1');
select lives_ok($$ select public.delete_account() $$, 'client C with no factor deletes their account at AAL1');
reset role;
select is_empty(
  $$ select 1 from auth.users where id = '00000000-0000-4000-a000-000000001903'
     union all select 1 from public.profiles where id = '00000000-0000-4000-a000-000000001903'
     union all select 1 from public.workspace_members where user_id = '00000000-0000-4000-a000-000000001903' $$,
  'C''s user, profile and memberships are gone');
select results_eq(
  $$ select name, uploaded_by is null from public.files where name like 'c-up%' order by name $$,
  $$ values ('c-up1', true), ('c-up2', true) $$,
  'C''s uploads stay, with a null uploader');
select results_eq(
  $$ select decision, comment from public.approvals where file_id = '00000000-0000-4000-f000-000000001901' and client_id is null $$,
  $$ values ('approved', 'looks good') $$,
  'C''s decision and comment stay, with a null client');
select results_eq(
  $$ select (select created_by is null from public.workspaces where id = '00000000-0000-4000-c000-000000001902'),
            (select invited_by is null from public.invitations where email = 'invited@example.test') $$,
  $$ values (true, true) $$,
  'WX and its invitation stay, with a null creator and a null inviter');
select results_eq(
  $$ select (select uploaded_by from public.files where name = 'd-up'),
            (select uploaded_by from public.files where name = 'x-up'),
            (select uploaded_by from public.files where name = 'dl'),
            (select count(*) from public.approvals where file_id = '00000000-0000-4000-f000-000000001901' and client_id is not null),
            (select count(*) from public.workspace_members where workspace_id = '00000000-0000-4000-c000-000000001901') $$,
  $$ values ('00000000-0000-4000-a000-000000001904'::uuid, '00000000-0000-4000-a000-000000001905'::uuid,
             '00000000-0000-4000-a000-000000001901'::uuid, 2::bigint, 3::bigint) $$,
  'other users'' files, decisions and memberships are untouched');
set local role authenticated;
select pg_temp.as_user('00000000-0000-4000-a000-000000001901', 'aal2');
select results_eq(
  $$ select f.name, f.uploaded_by from public.files f where f.name like 'c-up%' order by f.name $$,
  $$ values ('c-up1', null::uuid), ('c-up2', null::uuid) $$,
  'the owner still reads C''s files, each with a null uploader');
select pg_temp.as_user('00000000-0000-4000-a000-000000001903', 'aal1');
select is_empty($$ select 1 from public.workspaces $$, 'C''s old claims see no workspace');

-- ---- AC1: an enrolled client deletes their account at AAL2 ----
select pg_temp.as_user('00000000-0000-4000-a000-000000001904', 'aal2');
select lives_ok($$ select public.delete_account() $$, 'client D with a verified factor deletes their account at AAL2');
reset role;
select is_empty(
  $$ select 1 from auth.users where id = '00000000-0000-4000-a000-000000001904'
     union all select 1 from auth.mfa_factors where user_id = '00000000-0000-4000-a000-000000001904'
     union all select 1 from public.profiles where id = '00000000-0000-4000-a000-000000001904'
     union all select 1 from public.workspace_members where user_id = '00000000-0000-4000-a000-000000001904' $$,
  'D''s user, factor, profile and memberships are gone');
select results_eq(
  $$ select decision, comment from public.approvals where file_id = '00000000-0000-4000-f000-000000001901' and client_id is null order by decision $$,
  $$ values ('approved', 'looks good'), ('changes_requested', 'fix the title') $$,
  'two decisions with a null client sit on one file, comments intact');
select is((select uploaded_by from public.files where name = 'd-up'), null,
  'D''s upload stays, with a null uploader');
select results_eq(
  $$ select w.name, (select count(*) from public.workspace_members m where m.workspace_id = w.id)
       from public.workspaces w where w.id = '00000000-0000-4000-c000-000000001901' $$,
  $$ values ('WO', 2::bigint) $$,
  'WO still has its owner and X');

-- Another client can still change their own decision, and the null rows stay as they were.
set local role authenticated;
select pg_temp.as_user('00000000-0000-4000-a000-000000001905', 'aal1');
select lives_ok($$ select public.set_approval('00000000-0000-4000-f000-000000001901', 'changes_requested', 'later') $$,
  'client X still changes their own decision after others left');
reset role;
select results_eq(
  $$ select client_id is null, count(*), min(decision) from public.approvals
      where file_id = '00000000-0000-4000-f000-000000001901' group by 1 order by 1 $$,
  $$ values (false, 1::bigint, 'changes_requested'), (true, 2::bigint, 'approved') $$,
  'X''s decision changed in place; the two null-client decisions are unchanged');
select is((select comment from public.approvals where client_id = '00000000-0000-4000-a000-000000001905'), 'later',
  'X''s new comment is stored');

select * from finish();
rollback;
