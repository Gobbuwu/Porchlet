-- ADR 0069: list_sessions, end_other_sessions, and a token whose session has ended.
-- A has three sessions (one past its limit), B has one. Claims carry session_id as Supabase Auth issues them.
begin;
select plan(17);

insert into auth.users (id, email, email_confirmed_at) values
  ('00000000-0000-4000-a000-000000006901', 'a69@example.test', now()),
  ('00000000-0000-4000-a000-000000006902', 'b69@example.test', now());
insert into auth.sessions (id, user_id, created_at, updated_at) values
  ('00000000-0000-4000-b000-000000006901', '00000000-0000-4000-a000-000000006901', now(), now()),
  ('00000000-0000-4000-b000-000000006902', '00000000-0000-4000-a000-000000006901', now(), now()),
  ('00000000-0000-4000-b000-000000006903', '00000000-0000-4000-a000-000000006901', now(), now()),
  ('00000000-0000-4000-b000-000000006904', '00000000-0000-4000-a000-000000006901', now(), now()),
  ('00000000-0000-4000-b000-000000006905', '00000000-0000-4000-a000-000000006902', now(), now());
update auth.sessions set not_after = now() - interval '1 minute' where id = '00000000-0000-4000-b000-000000006904';

create function pg_temp.act(p_user text, p_session text) returns void language sql as $$
  select set_config('request.jwt.claims', json_strip_nulls(json_build_object(
    'sub', '00000000-0000-4000-a000-00000000690' || p_user, 'role', 'authenticated', 'aal', 'aal1',
    'session_id', '00000000-0000-4000-b000-00000000690' || p_session))::text, true);
$$;
grant execute on function pg_temp.act(text, text) to authenticated;
-- A password check in A's first session, as Porchlet's server records it (ADR 0072).
create function pg_temp.checked() returns void language sql security definer as $$
  insert into private.identity_checks (user_id, session_id)
    values ('00000000-0000-4000-a000-000000006901', '00000000-0000-4000-b000-000000006901')
    on conflict (user_id) do update set checked_at = excluded.checked_at;
$$;
grant execute on function pg_temp.checked() to authenticated;

select ok(not has_function_privilege('anon', 'public.list_sessions()', 'execute'), 'anon cannot list sessions');
select ok(not has_function_privilege('anon', 'public.end_other_sessions(uuid)', 'execute'), 'anon cannot end sessions');
select ok(not has_table_privilege('authenticated', 'auth.sessions', 'select,delete'), 'authenticated has no rights on auth.sessions itself');

set local role authenticated;
select pg_temp.act('1', '1');
select results_eq($$ select right(id::text, 1), is_current from public.list_sessions() $$,
  $$ values ('1', true), ('2', false), ('3', false) $$,
  'a user sees their own live sessions, the current one first and marked');
select is((select count(*)::int from public.profiles where id = (select auth.uid())), 1, 'a live session reads its profile');

-- Never another user's session, nor the current one.
select pg_temp.checked();
select is(public.end_other_sessions('00000000-0000-4000-b000-000000006905'), 0, 'another user''s session is not ended');
select pg_temp.checked();
select is(public.end_other_sessions('00000000-0000-4000-b000-000000006901'), 0, 'the current session is not ended');

select pg_temp.checked();
select is(public.end_other_sessions('00000000-0000-4000-b000-000000006902'), 1, 'one chosen session is ended');
reset role;
select set_eq($$ select right(id::text, 1) from auth.sessions where id::text like '00000000-0000-4000-b000-00000000690%' $$,
  $$ values ('1'), ('3'), ('4'), ('5') $$, 'only that one is gone');

-- The ended session's token still verifies until it expires, but does nothing.
set local role authenticated;
select pg_temp.act('1', '2');
select is((select count(*)::int from public.profiles), 0, 'an ended session''s token reads no row');
select throws_ok($$ select public.list_sessions() $$, 'P0001', 'mfa_required', 'nor runs a function');
select throws_ok($$ select public.end_other_sessions() $$, 'P0001', 'mfa_required', 'nor ends the others');

-- A token that names another user's session is refused as well.
select pg_temp.act('1', '5');
select is((select count(*)::int from public.profiles), 0, 'a session of someone else doesn''t count as live');

-- Without a session id there is no current session to keep.
select pg_temp.act('1', null);
select throws_ok($$ select public.end_other_sessions() $$, '42501', 'not_allowed', 'a token with no session id ends nothing');
select is((select count(*)::int from public.profiles where id = (select auth.uid())), 1, 'and is otherwise judged as before');

select pg_temp.act('1', '1');
select pg_temp.checked();
select is(public.end_other_sessions(), 2, 'no id ends every other session of the user');
reset role;
select set_eq($$ select right(id::text, 1) from auth.sessions where id::text like '00000000-0000-4000-b000-00000000690%' $$,
  $$ values ('1'), ('5') $$, 'the current session and the other user''s stay');

select * from finish();
rollback;
