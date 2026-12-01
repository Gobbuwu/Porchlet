-- Writing functions hold what they checked until they commit (ADR 0044, issue #54).
--
-- The race matrix in scripts/ci/db-race-check.sh found two functions that check a row without
-- locking it: create_invitation and clear_unconfirmed_signup read the caller's owner membership
-- (through private.is_owner) and clear_unconfirmed_signup reads the invitation, all unlocked. An
-- owner removed while the call runs, or an invitation withdrawn meanwhile, didn't stop a call that
-- had already passed its check. (Removing an owner needs a second owner, which the app never
-- makes, so no app path reaches this today; M3's file functions will reuse the helper below.)
--
-- The fix is one rule: a writing function locks every row its checks rely on, to the end of the
-- transaction. A change to that row then waits for the call to commit, and a call that waits on a
-- change re-reads the row and refuses. Locks go parent first, in the order a cascading delete
-- takes them (account, then workspace, then the rows under it), so a delete waits at its own row
-- instead of deadlocking inside its cascade. private.member_role_locked is the one place that
-- reads a membership for a writing function.

-- The caller's role in the workspace (null when not a member), with the membership row
-- share-locked to the end of the transaction: removing the member waits for the caller's call to
-- commit, and a call that waits on a removal sees no row. The caller's account and the workspace
-- are key-share locked first (the weakest lock a delete of either still waits on; it doesn't block
-- create_invitation's `for no key update` or foreign-key checks), so deleting either waits at its
-- own row, not inside its cascade to workspace_members (db-race-check check 8). Only for the
-- functions below (they run as postgres); not granted to the API roles. private.is_owner stays for
-- read-only callers.
-- security definer like is_owner, per the rule that 000_baseline tests for every function.
create function private.member_role_locked(p_workspace_id uuid) returns text
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_role text;
begin
  perform 1 from auth.users u where u.id = (select auth.uid()) for key share;
  perform 1 from public.workspaces w where w.id = p_workspace_id for key share;
  select m.role into v_role
    from public.workspace_members m
   where m.workspace_id = p_workspace_id and m.user_id = (select auth.uid())
     for share;
  return v_role;
end;
$$;
revoke all on function private.member_role_locked(uuid) from public, anon, authenticated;

-- As in 20261125010000_workspaces.sql, except that the owner check now holds the caller's
-- membership row (member_role_locked's locks first, then the workspace row lock, then the
-- per-owner advisory lock).
create or replace function public.create_invitation(p_workspace_id uuid, p_email text)
returns table (invitation_id uuid, token text)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_email text := lower(btrim(p_email));
  v_token bytea;
  v_id uuid;
begin
  if v_uid is null or p_workspace_id is null
     or private.member_role_locked(p_workspace_id) is distinct from 'owner' then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  if current_setting('transaction_isolation') <> 'read committed' then
    raise exception 'create_invitation needs read committed, not %', current_setting('transaction_isolation');
  end if;
  if v_email is null or char_length(v_email) > 254
     or v_email !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' then
    raise exception 'invalid_email' using errcode = 'P0001';
  end if;

  -- for no key update conflicts with itself, so parallel calls queue, but not with the key-share
  -- locks that foreign-key checks take, so project and membership inserts don't wait for it.
  perform 1 from public.workspaces w where w.id = p_workspace_id for no key update;
  perform pg_advisory_xact_lock(hashtextextended('porchlet.invitation_sends:' || v_uid::text, 0));

  if exists (
       select 1 from public.workspace_members m join auth.users u on u.id = m.user_id -- nolock: a pre-check; an accept landing meanwhile leaves an invitation that its own already_member check refuses
        where m.workspace_id = p_workspace_id and lower(u.email) = v_email) then
    raise exception 'already_member' using errcode = 'P0001';
  end if;
  if exists (
       select 1 from public.invitations i -- nolock: under the workspace row lock, which every create_invitation for this workspace takes
        where i.workspace_id = p_workspace_id and i.email = v_email
          and i.accepted_at is null and i.expires_at > now()) then
    raise exception 'invitation_pending' using errcode = 'P0001';
  end if;
  if (select count(*) from public.invitations i -- nolock: under the workspace row lock; only create_invitation adds pending invitations
       where i.workspace_id = p_workspace_id and i.accepted_at is null and i.expires_at > now()) >= 20 then
    raise exception 'workspace_invitation_limit' using errcode = 'P0001';
  end if;

  delete from private.invitation_sends s
   where s.user_id = v_uid and s.created_at <= now() - interval '1 hour';
  if (select count(*) from private.invitation_sends s where s.user_id = v_uid) >= 20 then -- nolock: under the per-owner advisory lock; only this function adds rows
    raise exception 'hourly_invitation_limit' using errcode = 'P0001';
  end if;

  v_token := extensions.gen_random_bytes(32);
  insert into public.invitations (workspace_id, email, token_hash, invited_by)
  values (p_workspace_id, v_email, extensions.digest(v_token, 'sha256'), v_uid)
  returning id into v_id;
  insert into private.invitation_sends (user_id) values (v_uid);

  invitation_id := v_id;
  token := encode(v_token, 'hex');
  return next;
end;
$$;

-- As in 20261125040000_invite_account_check.sql, except that the caller's owner membership (through
-- member_role_locked) and then the invitation row are share-locked before the account is deleted:
-- withdrawing the invitation, accepting it, or removing the owner waits for this call, and a call
-- that waits on one of them re-reads the row and refuses. The first read, unlocked, only finds the
-- workspace of an invitation the caller owns, so the call never locks another workspace's rows.
create or replace function public.clear_unconfirmed_signup(p_invitation_id uuid) returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_email text;
  v_workspace_id uuid;
  v_count integer;
begin
  if (select auth.uid()) is null then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  select i.workspace_id into v_workspace_id
    from public.invitations i join public.workspace_members m on m.workspace_id = i.workspace_id -- nolock: finds the workspace only; both rows are locked and re-read below
   where i.id = p_invitation_id and m.user_id = (select auth.uid()) and m.role = 'owner';
  if v_workspace_id is null or private.member_role_locked(v_workspace_id) is distinct from 'owner' then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  select i.email into v_email
    from public.invitations i
   where i.id = p_invitation_id
     and i.workspace_id = v_workspace_id
     and i.accepted_at is null
     and i.expires_at > now()
     for share;
  if v_email is null then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  delete from auth.users u
   where lower(u.email) = v_email
     and u.email_confirmed_at is null
     and u.last_sign_in_at is null
     and coalesce(u.encrypted_password, '') <> '';
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;
