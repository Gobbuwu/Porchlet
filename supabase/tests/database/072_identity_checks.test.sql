-- ADR 0072: a password check that Porchlet's server records, used up once by a change to how the
-- account is protected. A has two sessions, B has one. The trigger on auth.mfa_factors acts only on
-- Supabase Auth's own connection, so e2e/identity-checks.spec.ts tests it.
-- Covers: private.identity_checks
begin;
select plan(21);

delete from private.rate_limit_key;
insert into private.rate_limit_key (key_hash) values (extensions.digest('the-key', 'sha256'));
insert into auth.users (id, email, email_confirmed_at) values
  ('00000000-0000-4000-a000-000000007201', 'a72@example.test', now()),
  ('00000000-0000-4000-a000-000000007202', 'b72@example.test', now());
insert into auth.sessions (id, user_id, created_at, updated_at) values
  ('00000000-0000-4000-b000-000000007201', '00000000-0000-4000-a000-000000007201', now(), now()),
  ('00000000-0000-4000-b000-000000007202', '00000000-0000-4000-a000-000000007201', now(), now()),
  ('00000000-0000-4000-b000-000000007203', '00000000-0000-4000-a000-000000007202', now(), now());

create function pg_temp.act(p_user text, p_session text) returns void language sql as $$
  select set_config('request.jwt.claims', json_strip_nulls(json_build_object(
    'sub', '00000000-0000-4000-a000-00000000720' || p_user, 'role', 'authenticated', 'aal', 'aal1',
    'session_id', '00000000-0000-4000-b000-00000000720' || p_session))::text, true);
$$;
grant execute on function pg_temp.act(text, text) to authenticated;
create function pg_temp.age(p interval) returns void language sql security definer as $$
  update private.identity_checks set checked_at = clock_timestamp() - p;
$$;
grant execute on function pg_temp.age(interval) to authenticated;

select ok(not has_function_privilege('anon', 'public.record_identity_check(text)', 'execute'), 'anon cannot record a check');
select ok(not has_function_privilege('authenticated', 'private.use_identity_check(uuid, uuid)', 'execute'), 'a user cannot use one up directly');
select ok(not has_table_privilege('authenticated', 'private.identity_checks', 'select,insert,update,delete')
  and not has_table_privilege('anon', 'private.identity_checks', 'select,insert,update,delete')
  and not has_table_privilege('service_role', 'private.identity_checks', 'select,insert,update,delete'), 'the API roles have no rights on the table');
select ok((select relrowsecurity from pg_class where oid = 'private.identity_checks'::regclass), 'and it has row level security');

set local role authenticated;
select pg_temp.act('1', '1');
select throws_ok($$ select public.end_other_sessions() $$, 'P0001', 'identity_check_required', 'ending sessions needs a check');
select throws_ok($$ select public.delete_account() $$, 'P0001', 'identity_check_required', 'so does deleting the account');

-- Only the server can record one.
select is(public.record_identity_check('wrong'), false, 'a wrong key records nothing');
select is(public.record_identity_check(null), false, 'nor does no key');
select throws_ok($$ select public.end_other_sessions() $$, 'P0001', 'identity_check_required', 'and the change is still refused');
select pg_temp.act('1', null);
select is(public.record_identity_check('the-key'), false, 'a token with no session id records nothing');
select pg_temp.act('1', '3');
select throws_ok($$ select public.record_identity_check('the-key') $$, 'P0001', 'mfa_required', 'nor does a session that isn''t the user''s');

-- It belongs to one account and one session, and lasts a minute.
select pg_temp.act('1', '1');
select is(public.record_identity_check('the-key'), true, 'the server records a check');
select pg_temp.act('2', '3');
select throws_ok($$ select public.delete_account() $$, 'P0001', 'identity_check_required', 'it doesn''t serve another account');
reset role;
select is(private.use_identity_check('00000000-0000-4000-a000-000000007202', null), false, 'nor another account whose session isn''t known');
set local role authenticated;
select pg_temp.act('1', '2');
select throws_ok($$ select public.end_other_sessions() $$, 'P0001', 'identity_check_required', 'nor another session of the same account');
select pg_temp.act('1', '1');
select pg_temp.age('61 seconds');
select throws_ok($$ select public.end_other_sessions() $$, 'P0001', 'identity_check_required', 'nor after a minute');

-- It works once.
select is(public.record_identity_check('the-key'), true, 'a new check replaces the old one');
select is(public.end_other_sessions(), 1, 'with it, the other session ends');
select throws_ok($$ select public.end_other_sessions() $$, 'P0001', 'identity_check_required', 'a second change needs a second check');

select is(public.record_identity_check('the-key'), true, 'one more check');
select lives_ok($$ select public.delete_account() $$, 'and the account can be deleted');

select * from finish();
rollback;
