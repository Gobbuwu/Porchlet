-- ADR 0072: a change to how an account is protected needs a password (or authenticator code) that
-- Porchlet's server checked a moment ago, whichever way the change arrives. Checked by
-- supabase/tests/database/072_identity_checks.test.sql.
--
-- 1. public.record_identity_check(key): the server records that it just checked. Only the holder of
--    RATE_LIMIT_KEY can.
-- 2. private.use_identity_check(user, session): uses that record up, once and within a minute.
-- 3. delete_account and end_other_sessions use one, and so does a trigger on auth.mfa_factors.

-- One row per account: a newer check replaces an unused one.
create table private.identity_checks (
  user_id uuid primary key references auth.users (id) on delete cascade,
  session_id uuid not null,
  checked_at timestamptz not null default clock_timestamp()
);
alter table private.identity_checks enable row level security;
revoke all on table private.identity_checks from public, anon, authenticated, service_role;

create function public.record_identity_check(p_key text) returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_session uuid := ((select auth.jwt()) ->> 'session_id')::uuid;
begin
  if not private.rate_limit_key_ok(p_key) or v_uid is null or v_session is null then
    return false;
  end if;
  if not private.mfa_ok() then
    raise exception 'mfa_required' using errcode = 'P0001';
  end if;
  insert into private.identity_checks (user_id, session_id) values (v_uid, v_session)
    on conflict (user_id) do update set session_id = excluded.session_id, checked_at = excluded.checked_at;
  return true;
end;
$$;
revoke all on function public.record_identity_check(text) from public, anon, authenticated, service_role;
grant execute on function public.record_identity_check(text) to authenticated;

-- A null session matches any: Supabase Auth's own statements don't say which session asked.
create function private.use_identity_check(p_user_id uuid, p_session_id uuid) returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from private.identity_checks c
   where c.user_id = p_user_id and (p_session_id is null or c.session_id = p_session_id)
     and c.checked_at > clock_timestamp() - interval '1 minute';
  return found;
end;
$$;
revoke all on function private.use_identity_check(uuid, uuid) from public, anon, authenticated, service_role;

-- Only what Supabase Auth does is held to it: an operator's SQL (scripts/ops/reset-2fa.sql, a
-- restore) connects as another role. Dropping a set-up that was never confirmed protects nothing
-- and stays free, and so does an account's deletion: its user row is gone by then, or marked as deleted
-- when the operator asked Supabase Auth for a soft delete.
create function private.guard_mfa_factor() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if session_user <> 'supabase_auth_admin' then
    return coalesce(new, old);
  end if;
  if tg_op = 'DELETE' and (old.status <> 'verified'
     or not exists (select 1 from auth.users u where u.id = old.user_id and u.deleted_at is null)) then -- nolock: tells an account's deletion (its row is gone or marked in this transaction) from a removal
    return old;
  end if;
  if not private.use_identity_check(coalesce(new.user_id, old.user_id), null) then
    raise exception 'identity_check_required' using errcode = 'P0001';
  end if;
  return coalesce(new, old);
end;
$$;
revoke all on function private.guard_mfa_factor() from public, anon, authenticated, service_role;
create trigger guard_mfa_factor before insert or delete on auth.mfa_factors
  for each row execute function private.guard_mfa_factor();

-- As in 20261228120000_account_sessions.sql otherwise.
create or replace function public.end_other_sessions(p_session_id uuid default null) returns integer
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
  if not private.use_identity_check(v_uid, v_current::uuid) then
    raise exception 'identity_check_required' using errcode = 'P0001';
  end if;
  delete from auth.sessions s
   where s.user_id = v_uid and s.id::text <> v_current and (p_session_id is null or s.id = p_session_id);
  get diagnostics v_ended = row_count;
  return v_ended;
end;
$$;

-- As in 20261208000000_personal_data_retention.sql otherwise.
create or replace function public.delete_account() returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
begin
  if not private.mfa_ok() then
    raise exception 'mfa_required' using errcode = 'P0001';
  end if;
  if v_uid is null then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  perform 1 from auth.users u where u.id = v_uid for update;
  if not found then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  perform 1 from private.instance i where i.admin_user_id = v_uid for share;
  if found then
    raise exception 'is_instance_admin' using errcode = 'P0001';
  end if;
  perform 1 from public.workspaces w
   where w.id in (select m.workspace_id from public.workspace_members m where m.user_id = v_uid) -- nolock: finds the caller's workspaces to lock; the memberships are locked and re-read below
   order by w.id
     for key share;
  perform 1 from public.workspace_members m where m.user_id = v_uid and m.role = 'owner' for share;
  if found then
    raise exception 'owns_workspace' using errcode = 'P0001';
  end if;
  perform 1 from public.workspace_members m where m.user_id = v_uid for share;
  if not private.use_identity_check(v_uid, ((select auth.jwt()) ->> 'session_id')::uuid) then
    raise exception 'identity_check_required' using errcode = 'P0001';
  end if;
  -- The caller's account row is locked, so no call of theirs adds a row here meanwhile (every
  -- writing function takes that lock first and refuses once the account is gone).
  delete from private.invitation_sends s where s.user_id = v_uid;
  delete from private.file_uploads f where f.user_id = v_uid;
  delete from auth.users u where u.id = v_uid;
end;
$$;
