-- ADR 0069: a person sees and ends their own sessions, and an ended session stops at once. Checked by
-- supabase/tests/database/069_account_sessions.test.sql.
--
-- 1. private.mfa_ok() also wants the token's session to exist. Every table's restrictive policy and
--    every definer function starts with it (ADR 0050), so one place covers them all.
-- 2. public.list_sessions() and public.end_other_sessions(id): the caller's own sessions only.

-- Supabase Auth puts session_id in every access token of a session. A token without one belongs to no
-- session that could have ended, so it is judged as before.
create or replace function private.mfa_ok() returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select (
    (select auth.jwt()) ->> 'session_id' is null
    or exists (
      select 1 from auth.sessions s -- nolock: a session ended meanwhile changes the next call, not this one
       where s.id::text = (select auth.jwt()) ->> 'session_id' and s.user_id = (select auth.uid()))
  ) and (
    private.aal2() or not exists (
      select 1 from auth.mfa_factors f -- nolock: the caller's own factors, read to decide this call only; the JWT's aal claim is what the session proved, and a factor verified or removed meanwhile changes the next call, not this one
       where f.user_id = (select auth.uid()) and f.status = 'verified'));
$$;

-- Supabase Auth sees the app's server, not the browser, so its ip and user_agent describe the server
-- and are left out.
create function public.list_sessions()
returns table (id uuid, signed_in_at timestamptz, last_used_at timestamptz, is_current boolean)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not private.mfa_ok() then
    raise exception 'mfa_required' using errcode = 'P0001';
  end if;
  return query
    select s.id, s.created_at, coalesce(s.refreshed_at at time zone 'utc', s.created_at),
           s.id::text is not distinct from (select auth.jwt()) ->> 'session_id'
      from auth.sessions s
     where s.user_id = (select auth.uid()) and (s.not_after is null or s.not_after > now())
     order by 4 desc, 3 desc, s.id;
end;
$$;

-- Ends one other session of the caller, or all of them when p_session_id is null. Returns how many.
create function public.end_other_sessions(p_session_id uuid default null) returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_current text := (select auth.jwt()) ->> 'session_id';
  v_ended integer;
begin
  if not private.mfa_ok() then
    raise exception 'mfa_required' using errcode = 'P0001';
  end if;
  -- Without a current session to keep, "all others" would be all.
  if v_uid is null or v_current is null then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  delete from auth.sessions s
   where s.user_id = v_uid and s.id::text <> v_current and (p_session_id is null or s.id = p_session_id);
  get diagnostics v_ended = row_count;
  return v_ended;
end;
$$;

revoke all on function public.list_sessions(), public.end_other_sessions(uuid) from public, anon, authenticated;
grant execute on function public.list_sessions(), public.end_other_sessions(uuid) to authenticated;
