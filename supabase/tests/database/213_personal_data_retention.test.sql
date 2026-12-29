-- M6 issue #213, spec #195 US18, D20: personal data does not outlive its purpose.
--   * AC1: after public.delete_account(), no row in private.invitation_sends or private.file_uploads
--     holds the deleted user's id; another user's rows stay.
--   * AC2: the hourly cleanup job (cron job porchlet-delete-unused-invited-users, whose command is
--     read from cron.job and run as it stands) deletes an invitation that expired more than 30 days
--     ago and keeps one that expired less than 30 days ago, a pending one and an accepted one.
-- Locked (ADR 0049): merged before the migration; #213's PR moves it to supabase/tests/database/ unchanged.
-- Covers: public.invitations
begin;
select plan(8);

insert into auth.users (id, email, email_confirmed_at) values
  ('00000000-0000-4000-a000-000000021301', 'o@example.test', now()),
  ('00000000-0000-4000-a000-000000021302', 'c@example.test', now()),
  ('00000000-0000-4000-a000-000000021303', 'k@example.test', now());
insert into public.workspaces (id, name, created_by) values
  ('00000000-0000-4000-c000-000000021301', 'W', '00000000-0000-4000-a000-000000021301');
insert into public.workspace_members (workspace_id, user_id, role) values
  ('00000000-0000-4000-c000-000000021301', '00000000-0000-4000-a000-000000021301', 'owner'),
  ('00000000-0000-4000-c000-000000021301', '00000000-0000-4000-a000-000000021302', 'client'),
  ('00000000-0000-4000-c000-000000021301', '00000000-0000-4000-a000-000000021303', 'client');

-- C (to be deleted) and K (kept) each have rows in both rate-limit tables.
insert into private.invitation_sends (user_id) values
  ('00000000-0000-4000-a000-000000021302'), ('00000000-0000-4000-a000-000000021302'),
  ('00000000-0000-4000-a000-000000021303');
insert into private.file_uploads (user_id) values
  ('00000000-0000-4000-a000-000000021302'), ('00000000-0000-4000-a000-000000021302'),
  ('00000000-0000-4000-a000-000000021303');

select is((select count(*)::int from private.invitation_sends where user_id = '00000000-0000-4000-a000-000000021302'), 2,
  'setup: the client has invitation_sends rows');
select is((select count(*)::int from private.file_uploads where user_id = '00000000-0000-4000-a000-000000021302'), 2,
  'setup: the client has file_uploads rows');

create function pg_temp.as_user(p_uid text, p_aal text) returns void language sql as $$
  select set_config('request.jwt.claims',
    json_build_object('sub', p_uid, 'role', 'authenticated', 'aal', p_aal)::text, true);
$$;
grant execute on function pg_temp.as_user(text, text) to authenticated;

-- ---- AC1 ----
insert into private.identity_checks (user_id, session_id) values ('00000000-0000-4000-a000-000000021302', gen_random_uuid()); -- the password check that delete_account uses up (ADR 0072)
set local role authenticated;
select pg_temp.as_user('00000000-0000-4000-a000-000000021302', 'aal1');
select lives_ok($$ select public.delete_account() $$, 'a client with no factor deletes their account');
reset role;

select is((select count(*)::int from auth.users where id = '00000000-0000-4000-a000-000000021302'), 0,
  'the account is gone');
select is((select count(*)::int from private.invitation_sends where user_id = '00000000-0000-4000-a000-000000021302')
        + (select count(*)::int from private.file_uploads where user_id = '00000000-0000-4000-a000-000000021302'), 0,
  'AC1: no row in private.invitation_sends or private.file_uploads holds the deleted user''s id');
select is((select count(*)::int from private.invitation_sends where user_id = '00000000-0000-4000-a000-000000021303')
        + (select count(*)::int from private.file_uploads where user_id = '00000000-0000-4000-a000-000000021303'), 2,
  'another user''s rows in both tables stay');

-- ---- AC2 ----
insert into public.invitations (id, workspace_id, email, token_hash, invited_by, expires_at, created_at, accepted_at) values
  ('00000000-0000-4000-d000-000000021301', '00000000-0000-4000-c000-000000021301', 'old@example.test', extensions.gen_random_bytes(32), '00000000-0000-4000-a000-000000021301', now() - interval '31 days', now() - interval '38 days', null),
  ('00000000-0000-4000-d000-000000021302', '00000000-0000-4000-c000-000000021301', 'recent@example.test', extensions.gen_random_bytes(32), '00000000-0000-4000-a000-000000021301', now() - interval '29 days', now() - interval '36 days', null),
  ('00000000-0000-4000-d000-000000021303', '00000000-0000-4000-c000-000000021301', 'pending@example.test', extensions.gen_random_bytes(32), '00000000-0000-4000-a000-000000021301', now() + interval '3 days', now() - interval '4 days', null);

-- Runs the hourly job exactly as scheduled, without waiting for pg_cron.
create function pg_temp.run_hourly_job() returns void language plpgsql as $$
declare v_cmd text;
begin
  select j.command into strict v_cmd from cron.job j where j.jobname = 'porchlet-delete-unused-invited-users';
  execute v_cmd;
end;
$$;
select pg_temp.run_hourly_job();

select is((select count(*)::int from public.invitations where id = '00000000-0000-4000-d000-000000021301'), 0,
  'AC2: an invitation that expired 31 days ago is removed by the hourly job');
select is((select count(*)::int from public.invitations where id in
  ('00000000-0000-4000-d000-000000021302', '00000000-0000-4000-d000-000000021303')), 2,
  'AC2: one that expired 29 days ago and a pending one stay');

select * from finish();
rollback;
