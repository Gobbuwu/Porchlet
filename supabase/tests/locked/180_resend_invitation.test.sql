-- M4 issue #114, ADR 0051, spec #104 D8, T3 and T11: public.resend_invitation(p_invitation_id uuid)
-- returns text, seen from the API. Users: A owns WA (no factor), C is A's client, P owns WP and has
-- a verified TOTP factor (a row in auth.mfa_factors), B owns WB, E belongs to nothing, I, K and U
-- are invitees (confirmed accounts). A invites i@, j@, k@, u@ and m@ into WA; P invites q@ into WP.
-- Claims carry "aal": aal1 after a password, aal2 after a TOTP code (ADR 0050).
--   * AC1: a resend returns a new 64-hex token; only its sha256 is stored; the old token answers
--     invitation_invalid at accept_invitation, the new one accepts; the row (id, email, inviter) is
--     the same and still unaccepted; created_at and expires_at restart; an expired but unaccepted
--     invitation can be resent and the new link works.
--   * AC2: an accepted invitation answers invitation_used (P0001); a client, an outsider, another
--     workspace's owner, a JWT without sub, a null id and an unknown id answer not_allowed (42501);
--     an owner at AAL1 answers mfa_required (P0001), both an owner with no factor (D3) and an
--     enrolled owner (D2); a refusal rotates nothing and costs nothing; an enrolled owner at AAL2
--     can resend.
--   * AC3: a resend is counted in private.invitation_sends; the 21st send of the hour is refused
--     with hourly_invitation_limit (P0001) and rotates nothing; sends and resends share the limit.
-- Locked (ADR 0049): merged before the migration; #114's PR moves it to supabase/tests/database/
-- unchanged. The race rows (AC4) are in supabase/tests/locked/race/180_resend_invitation.sh.
-- Covers: public.invitations, private.invitation_sends
begin;
select plan(35);

insert into auth.users (id, email, email_confirmed_at) values
  ('00000000-0000-4000-a000-000000001801', 'a@example.test', now()),
  ('00000000-0000-4000-a000-000000001802', 'p@example.test', now()),
  ('00000000-0000-4000-a000-000000001803', 'c@example.test', now()),
  ('00000000-0000-4000-a000-000000001804', 'e@example.test', now()),
  ('00000000-0000-4000-a000-000000001805', 'b@example.test', now()),
  ('00000000-0000-4000-a000-000000001806', 'i@example.test', now()),
  ('00000000-0000-4000-a000-000000001807', 'k@example.test', now()),
  ('00000000-0000-4000-a000-000000001808', 'u@example.test', now());
insert into auth.mfa_factors (id, user_id, friendly_name, factor_type, status, created_at, updated_at) values
  ('00000000-0000-4000-b000-000000001802', '00000000-0000-4000-a000-000000001802', 'phone', 'totp', 'verified', now(), now());
insert into public.workspaces (id, name, created_by) values
  ('00000000-0000-4000-c000-000000001801', 'WA', '00000000-0000-4000-a000-000000001801'),
  ('00000000-0000-4000-c000-000000001802', 'WP', '00000000-0000-4000-a000-000000001802'),
  ('00000000-0000-4000-c000-000000001803', 'WB', '00000000-0000-4000-a000-000000001805');
insert into public.workspace_members (workspace_id, user_id, role) values
  ('00000000-0000-4000-c000-000000001801', '00000000-0000-4000-a000-000000001801', 'owner'),
  ('00000000-0000-4000-c000-000000001801', '00000000-0000-4000-a000-000000001803', 'client'),
  ('00000000-0000-4000-c000-000000001802', '00000000-0000-4000-a000-000000001802', 'owner'),
  ('00000000-0000-4000-c000-000000001803', '00000000-0000-4000-a000-000000001805', 'owner');

create function pg_temp.as_user(p_uid text, p_aal text) returns void language sql as $$
  select set_config('request.jwt.claims',
    json_build_object('sub', p_uid, 'role', 'authenticated', 'aal', p_aal)::text, true);
$$;
grant execute on function pg_temp.as_user(text, text) to authenticated;
create temp table tokens (name text primary key, invitation_id uuid, token text);
grant select, insert on tokens to authenticated;

set local role authenticated;
select pg_temp.as_user('00000000-0000-4000-a000-000000001801', 'aal2');
insert into tokens select 'I', i.invitation_id, i.token from public.create_invitation('00000000-0000-4000-c000-000000001801', 'i@example.test') i;
insert into tokens select 'J', i.invitation_id, i.token from public.create_invitation('00000000-0000-4000-c000-000000001801', 'j@example.test') i;
insert into tokens select 'K', i.invitation_id, i.token from public.create_invitation('00000000-0000-4000-c000-000000001801', 'k@example.test') i;
insert into tokens select 'U', i.invitation_id, i.token from public.create_invitation('00000000-0000-4000-c000-000000001801', 'u@example.test') i;
insert into tokens select 'M', i.invitation_id, i.token from public.create_invitation('00000000-0000-4000-c000-000000001801', 'm@example.test') i;
select pg_temp.as_user('00000000-0000-4000-a000-000000001802', 'aal2');
insert into tokens select 'Q', i.invitation_id, i.token from public.create_invitation('00000000-0000-4000-c000-000000001802', 'q@example.test') i;

-- ---- AC1: a new token; the old one stops working ----
select has_function('public', 'resend_invitation', array['uuid'], 'public.resend_invitation(uuid) exists');
select pg_temp.as_user('00000000-0000-4000-a000-000000001801', 'aal2');
select lives_ok(
  format($$ insert into tokens select 'I2', %L::uuid, public.resend_invitation(%L::uuid) $$,
         (select invitation_id from tokens where name = 'I'), (select invitation_id from tokens where name = 'I')),
  'owner A resends I''s invitation');
select matches((select token from tokens where name = 'I2'), '^[0-9a-f]{64}$',
  'the new token is 32 random bytes as 64 hex characters');
select ok((select token from tokens where name = 'I2') <> (select token from tokens where name = 'I'),
  'the new token differs from the old one');
select results_eq(
  $$ select email, invited_by, accepted_at is null from public.invitations where id = (select invitation_id from tokens where name = 'I') $$,
  $$ values ('i@example.test', '00000000-0000-4000-a000-000000001801'::uuid, true) $$,
  'the invitation is the same row: same email and inviter, still unaccepted');
select is((select count(*)::int from public.invitations where email = 'i@example.test'), 1,
  'a resend makes no second invitation row');
reset role;
select is(
  (select token_hash from public.invitations where id = (select invitation_id from tokens where name = 'I')),
  extensions.digest(decode((select token from tokens where name = 'I2'), 'hex'), 'sha256'),
  'only the sha256 of the new token is stored');
set local role authenticated;
select pg_temp.as_user('00000000-0000-4000-a000-000000001806', 'aal2');
select throws_ok(format('select public.accept_invitation(%L)', (select token from tokens where name = 'I')),
  'P0001', 'invitation_invalid', 'the old token answers invitation_invalid');
select lives_ok(format('select public.accept_invitation(%L)', (select token from tokens where name = 'I2')),
  'the new token accepts');
select results_eq(
  $$ select role from public.workspace_members where workspace_id = '00000000-0000-4000-c000-000000001801' and user_id = '00000000-0000-4000-a000-000000001806' $$,
  $$ values ('client') $$, 'I is now a client of WA');

-- created_at and expires_at restart: J's invitation is 3 days old before the resend.
reset role;
update public.invitations set created_at = now() - interval '3 days', expires_at = now() + interval '4 days'
 where id = (select invitation_id from tokens where name = 'J');
set local role authenticated;
select pg_temp.as_user('00000000-0000-4000-a000-000000001801', 'aal2');
select lives_ok(
  format($$ insert into tokens select 'J2', %L::uuid, public.resend_invitation(%L::uuid) $$,
         (select invitation_id from tokens where name = 'J'), (select invitation_id from tokens where name = 'J')),
  'owner A resends J''s invitation, three days old');
reset role;
select results_eq(
  $$ select created_at between now() - interval '1 minute' and now() + interval '1 minute',
            expires_at between now() + interval '7 days' - interval '1 minute' and now() + interval '7 days' + interval '1 minute',
            accepted_at is null
       from public.invitations where id = (select invitation_id from tokens where name = 'J') $$,
  $$ values (true, true, true) $$,
  'created_at is reset to now and the expiry restarts at 7 days');

-- An invitation that has expired but was never accepted can be sent again, and the new link works.
update public.invitations set expires_at = now() - interval '1 second'
 where id = (select invitation_id from tokens where name = 'K');
set local role authenticated;
select pg_temp.as_user('00000000-0000-4000-a000-000000001801', 'aal2');
select lives_ok(
  format($$ insert into tokens select 'K2', %L::uuid, public.resend_invitation(%L::uuid) $$,
         (select invitation_id from tokens where name = 'K'), (select invitation_id from tokens where name = 'K')),
  'owner A resends K''s expired invitation');
select pg_temp.as_user('00000000-0000-4000-a000-000000001807', 'aal2');
select lives_ok(format('select public.accept_invitation(%L)', (select token from tokens where name = 'K2')),
  'K accepts the new link of the expired invitation');
select results_eq(
  $$ select role from public.workspace_members where workspace_id = '00000000-0000-4000-c000-000000001801' and user_id = '00000000-0000-4000-a000-000000001807' $$,
  $$ values ('client') $$, 'K is now a client of WA');

-- ---- AC2: refusals ----
select pg_temp.as_user('00000000-0000-4000-a000-000000001808', 'aal2');
select lives_ok(format('select public.accept_invitation(%L)', (select token from tokens where name = 'U')),
  'U accepts their invitation');
select pg_temp.as_user('00000000-0000-4000-a000-000000001801', 'aal2');
select throws_ok(format('select public.resend_invitation(%L::uuid)', (select invitation_id from tokens where name = 'U')),
  'P0001', 'invitation_used', 'an accepted invitation cannot be sent again: invitation_used');
select pg_temp.as_user('00000000-0000-4000-a000-000000001803', 'aal2');
select throws_ok(format('select public.resend_invitation(%L::uuid)', (select invitation_id from tokens where name = 'M')),
  '42501', 'not_allowed', 'client C cannot resend: not_allowed');
select pg_temp.as_user('00000000-0000-4000-a000-000000001804', 'aal2');
select throws_ok(format('select public.resend_invitation(%L::uuid)', (select invitation_id from tokens where name = 'M')),
  '42501', 'not_allowed', 'outsider E cannot resend: not_allowed');
select pg_temp.as_user('00000000-0000-4000-a000-000000001805', 'aal2');
select throws_ok(format('select public.resend_invitation(%L::uuid)', (select invitation_id from tokens where name = 'M')),
  '42501', 'not_allowed', 'owner B of another workspace cannot resend WA''s invitation: not_allowed');
select set_config('request.jwt.claims', '{"role":"authenticated"}', true);
select throws_ok(format('select public.resend_invitation(%L::uuid)', (select invitation_id from tokens where name = 'M')),
  '42501', 'not_allowed', 'a JWT with no sub cannot resend: not_allowed');
select pg_temp.as_user('00000000-0000-4000-a000-000000001801', 'aal2');
select throws_ok($$ select public.resend_invitation(null) $$, '42501', 'not_allowed', 'a null id is refused: not_allowed');
select throws_ok($$ select public.resend_invitation('00000000-0000-4000-e000-000000001899') $$, '42501', 'not_allowed',
  'an unknown id is refused: not_allowed');
select pg_temp.as_user('00000000-0000-4000-a000-000000001801', 'aal1');
select throws_ok(format('select public.resend_invitation(%L::uuid)', (select invitation_id from tokens where name = 'M')),
  'P0001', 'mfa_required', 'owner A with no factor at AAL1: mfa_required (D3)');
select pg_temp.as_user('00000000-0000-4000-a000-000000001802', 'aal1');
select throws_ok(format('select public.resend_invitation(%L::uuid)', (select invitation_id from tokens where name = 'Q')),
  'P0001', 'mfa_required', 'owner P with a verified factor at AAL1: mfa_required (D2)');
reset role;
select is(
  (select bool_and(i.token_hash = extensions.digest(decode(t.token, 'hex'), 'sha256'))
     from public.invitations i join tokens t on t.invitation_id = i.id where t.name in ('M', 'Q')),
  true, 'the refused resends rotated no token: M and Q still have their first token');
select is((select count(*)::int from private.invitation_sends where user_id = '00000000-0000-4000-a000-000000001801'), 8,
  'A''s 5 invitations and 3 resends are counted; no refused resend is');
set local role authenticated;
select pg_temp.as_user('00000000-0000-4000-a000-000000001802', 'aal2');
select lives_ok(
  format($$ insert into tokens select 'Q2', %L::uuid, public.resend_invitation(%L::uuid) $$,
         (select invitation_id from tokens where name = 'Q'), (select invitation_id from tokens where name = 'Q')),
  'owner P with a verified factor resends at AAL2');
reset role;
select is((select token_hash from public.invitations where id = (select invitation_id from tokens where name = 'Q')),
  extensions.digest(decode((select token from tokens where name = 'Q2'), 'hex'), 'sha256'),
  'P''s resend stored the new token''s hash');

-- ---- AC3: a resend counts against the hourly limit of 20 ----
delete from private.invitation_sends where user_id = '00000000-0000-4000-a000-000000001801';
insert into private.invitation_sends (user_id, created_at)
  select '00000000-0000-4000-a000-000000001801', now() - interval '10 minutes' from generate_series(1, 18);
insert into private.invitation_sends (user_id, created_at)
  select '00000000-0000-4000-a000-000000001801', now() - interval '61 minutes' from generate_series(1, 30);
set local role authenticated;
select pg_temp.as_user('00000000-0000-4000-a000-000000001801', 'aal2');
select lives_ok(
  format($$ insert into tokens select 'M2', %L::uuid, public.resend_invitation(%L::uuid) $$,
         (select invitation_id from tokens where name = 'M'), (select invitation_id from tokens where name = 'M')),
  'the 19th send of the hour (a resend) is allowed');
select lives_ok(
  format($$ insert into tokens select 'M3', %L::uuid, public.resend_invitation(%L::uuid) $$,
         (select invitation_id from tokens where name = 'M'), (select invitation_id from tokens where name = 'M')),
  'the 20th send of the hour (a resend) is allowed; older sends do not count');
select throws_ok(format('select public.resend_invitation(%L::uuid)', (select invitation_id from tokens where name = 'M')),
  'P0001', 'hourly_invitation_limit', 'the 21st send of the hour is refused: hourly_invitation_limit');
select throws_ok($$ select * from public.create_invitation('00000000-0000-4000-c000-000000001801', 'h21@example.test') $$,
  'P0001', 'hourly_invitation_limit', 'resends and invitations share the limit: a new invitation is refused too');
reset role;
select is((select count(*)::int from private.invitation_sends
            where user_id = '00000000-0000-4000-a000-000000001801' and created_at > now() - interval '1 hour'), 20,
  'the two resends added two sends; the refusals added none');
select is((select token_hash from public.invitations where id = (select invitation_id from tokens where name = 'M')),
  extensions.digest(decode((select token from tokens where name = 'M3'), 'hex'), 'sha256'),
  'the refused resend rotated nothing: M still has the token of the 20th send');

select * from finish();
rollback;
