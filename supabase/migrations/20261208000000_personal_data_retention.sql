-- M6 issue #213, ADR 0061, spec #195 US18, D20: personal data does not outlive its purpose. Checked by
-- supabase/tests/database/213_personal_data_retention.test.sql.
--
-- 1. public.delete_account() also deletes the caller's rows in private.invitation_sends and
--    private.file_uploads. Neither table references auth.users (user_id has no foreign key), so
--    the cascade left them behind. As in 20261206200000_delete_account.sql otherwise.
-- 2. private.delete_unused_invited_users() (the hourly job porchlet-delete-unused-invited-users,
--    unchanged, still calls it with no argument) also deletes unaccepted invitations that expired
--    more than 30 days ago. Accepted invitations stay: they record who joined a workspace.
--    The accounts step runs first, so the returned count is still the accounts deleted.
--    Deleting an invitation fires invitations_after_delete, which re-checks the invited address
--    (no open invitation left: an unused invited account goes). Lock order is invitation, then
--    account, as in accept_invitation and clear_unconfirmed_signup (ADR 0044).

-- 1. delete_account -------------------------------------------------------------------------------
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
  -- The caller's account row is locked, so no call of theirs adds a row here meanwhile (every
  -- writing function takes that lock first and refuses once the account is gone).
  delete from private.invitation_sends s where s.user_id = v_uid;
  delete from private.file_uploads f where f.user_id = v_uid;
  delete from auth.users u where u.id = v_uid;
end;
$$;
revoke all on function public.delete_account() from public, anon, authenticated;
grant execute on function public.delete_account() to authenticated;

-- 2. the hourly job's function ---------------------------------------------------------------------
create or replace function private.delete_unused_invited_users(p_email text default null) returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  delete from auth.users u
   where u.invited_at is not null
     and u.email_confirmed_at is null
     and u.last_sign_in_at is null
     and (case when p_email is null
               then exists (select 1 from public.invitations i -- nolock: only picks candidates for the sweep; each one is re-checked by has_open_invitation after its row lock
                             where i.email = lower(u.email) and i.accepted_at is null)
               else lower(u.email) = lower(p_email) end)
     and not private.has_open_invitation(u.email);
  get diagnostics v_count = row_count;
  -- The 30-day retention window (ADR 0061). Only the hourly job (no address) applies it.
  if p_email is null then
    delete from public.invitations i
     where i.accepted_at is null
       and i.expires_at < now() - interval '30 days';
  end if;
  return v_count;
end;
$$;
