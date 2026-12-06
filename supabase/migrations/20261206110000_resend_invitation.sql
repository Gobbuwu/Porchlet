-- M4 issue #114, ADR 0051, spec #104 D8, T3 and T11: public.resend_invitation(p_invitation_id)
-- sends an open invitation again. Checked by supabase/tests/database/180_resend_invitation.test.sql
-- and the race rows in supabase/tests/race/180_resend_invitation.sh.
--
-- Only the token's sha256 is stored (ADR 0024), so the same link can't be sent twice: a resend
-- stores the hash of a new token and returns the raw token once. The old link then answers
-- invitation_invalid at accept_invitation. created_at is reset and expires_at restarts at 7 days
-- (the column default), so an expired but unaccepted invitation can be sent again. A resend is a
-- send: it adds a row to private.invitation_sends, so it counts against the owner's 20 an hour with
-- create_invitation's (hourly_invitation_limit), and a resend can't be used to mail-bomb.
--
-- Checks, in this order: mfa_ok (mfa_required), the caller owns the invitation's workspace
-- (not_allowed, also for a null, unknown or just-withdrawn id), aal2 (mfa_required), the invitation
-- is not accepted (invitation_used), the hourly limit. Locks (ADR 0044), parent first:
-- member_role_locked (account, workspace and the caller's membership), the workspace row (for no
-- key update, as create_invitation), the per-owner advisory lock, then the invitation row. An
-- accept in flight holds the invitation row, so the resend waits and then refuses with
-- invitation_used; a withdrawal in flight deletes the row, so the resend waits and then refuses
-- with not_allowed; removing the owner while the call runs waits for it.
-- The hourly count is read under the advisory lock, so it needs a snapshot taken after the lock:
-- read committed, which PostgREST uses; any other level raises, as create_invitation does.
create function public.resend_invitation(p_invitation_id uuid) returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_workspace_id uuid;
  v_accepted_at timestamptz;
  v_token bytea;
begin
  if not private.mfa_ok() then
    raise exception 'mfa_required' using errcode = 'P0001';
  end if;
  if v_uid is null or p_invitation_id is null then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  select i.workspace_id into v_workspace_id
    from public.invitations i join public.workspace_members m on m.workspace_id = i.workspace_id -- nolock: finds the workspace only; both rows are locked and re-read below
   where i.id = p_invitation_id and m.user_id = v_uid and m.role = 'owner';
  if v_workspace_id is null or private.member_role_locked(v_workspace_id) is distinct from 'owner' then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  if not private.aal2() then
    raise exception 'mfa_required' using errcode = 'P0001';
  end if;

  if current_setting('transaction_isolation') <> 'read committed' then
    raise exception 'resend_invitation needs read committed, not %', current_setting('transaction_isolation');
  end if;

  -- for no key update conflicts with itself, so parallel sends in this workspace queue, but not
  -- with the key-share locks that foreign-key checks take (as create_invitation).
  perform 1 from public.workspaces w where w.id = v_workspace_id for no key update;
  perform pg_advisory_xact_lock(hashtextextended('porchlet.invitation_sends:' || v_uid::text, 0));

  select i.accepted_at into v_accepted_at
    from public.invitations i
   where i.id = p_invitation_id and i.workspace_id = v_workspace_id
     for update;
  if not found then -- withdrawn while this call waited
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  if v_accepted_at is not null then
    raise exception 'invitation_used' using errcode = 'P0001';
  end if;

  delete from private.invitation_sends s
   where s.user_id = v_uid and s.created_at <= now() - interval '1 hour';
  if (select count(*) from private.invitation_sends s where s.user_id = v_uid) >= 20 then -- nolock: under the per-owner advisory lock, which create_invitation and this function take before they add rows
    raise exception 'hourly_invitation_limit' using errcode = 'P0001';
  end if;

  v_token := extensions.gen_random_bytes(32);
  update public.invitations
     set token_hash = extensions.digest(v_token, 'sha256'),
         created_at = now(),
         expires_at = now() + interval '7 days'
   where id = p_invitation_id;
  insert into private.invitation_sends (user_id) values (v_uid);
  return encode(v_token, 'hex');
end;
$$;

revoke all on function public.resend_invitation(uuid) from public, anon, authenticated;
grant execute on function public.resend_invitation(uuid) to authenticated;
