-- Issue #267, spec #260 US7, D7, ADR 0066: an owner deletes a workspace. Checked by
-- supabase/tests/database/267_delete_workspace.test.sql and supabase/tests/race/267_delete_workspace.sh.
--
-- 1. public.delete_workspace(id, name): an owner at AAL2 who gives the workspace's name deletes it;
--    members, invitations and projects go by cascade. It refuses while any file row is left
--    (workspace_has_files), so no stored object loses its row: the app deletes the files first, each
--    with start_delete and finish_delete. The name is checked before the files, so the app never
--    deletes a file for a wrong name.
-- 2. accept_invitation locks the workspace before the invitation. A workspace delete now takes them in
--    that order (its cascade), and the opposite order could deadlock.

-- The workspace is locked for update at once, not through private.member_role_locked: that takes it for
-- key share, and two deletes upgrading the same share lock would deadlock. Account, workspace,
-- membership is the same order (ADR 0044).
create function public.delete_workspace(p_workspace_id uuid, p_name text) returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_name text;
begin
  if not private.mfa_ok() then
    raise exception 'mfa_required' using errcode = 'P0001';
  end if;
  -- A caller who is no owner stops here, so they never hold another workspace's row.
  if v_uid is null or p_workspace_id is null or not private.is_owner(p_workspace_id) then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  if not private.aal2() then
    raise exception 'mfa_required' using errcode = 'P0001';
  end if;
  perform 1 from auth.users u where u.id = v_uid for key share;
  select w.name into v_name from public.workspaces w where w.id = p_workspace_id for update;
  perform 1 from public.workspace_members m
    where m.workspace_id = p_workspace_id and m.user_id = v_uid and m.role = 'owner'
      for share;
  if not found then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  -- A page shows a run of spaces, or a no-break space, as one space, and the owner types what they see.
  if regexp_replace(p_name, '[ \u00A0]+', ' ', 'g') is distinct from regexp_replace(v_name, '[ \u00A0]+', ' ', 'g') then
    raise exception 'workspace_name_mismatch' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.files f where f.workspace_id = p_workspace_id) then -- nolock: under the workspace row lock, which every add_file for this workspace takes; only add_file adds rows
    raise exception 'workspace_has_files' using errcode = 'P0001';
  end if;
  delete from public.workspaces w where w.id = p_workspace_id;
end;
$$;
revoke all on function public.delete_workspace(uuid, text) from public, anon, authenticated;
grant execute on function public.delete_workspace(uuid, text) to authenticated;

-- accept_invitation: section 2 above. As in 20261206200000_delete_account.sql otherwise.
create or replace function public.accept_invitation(p_token text) returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_hash bytea;
  v_inv record;
  v_email text;
  v_confirmed timestamptz;
begin
  if not private.mfa_ok() then
    raise exception 'mfa_required' using errcode = 'P0001';
  end if;
  if v_uid is null then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  if p_token is null or p_token !~ '^[0-9a-f]{64}$' then
    raise exception 'invitation_invalid' using errcode = 'P0001';
  end if;
  v_hash := extensions.digest(decode(p_token, 'hex'), 'sha256');

  -- The workspace first, then the invitation: the order a cascading delete takes them.
  perform 1 from public.workspaces w
   where w.id = (select i.workspace_id from public.invitations i where i.token_hash = v_hash) -- nolock: finds the workspace only; the invitation is locked and read below
     for key share;
  select i.id, i.workspace_id, i.email, i.expires_at, i.accepted_at into v_inv
    from public.invitations i where i.token_hash = v_hash
     for update;
  if not found then
    raise exception 'invitation_invalid' using errcode = 'P0001';
  end if;
  if v_inv.accepted_at is not null then
    raise exception 'invitation_used' using errcode = 'P0001';
  end if;
  if v_inv.expires_at <= now() then
    raise exception 'invitation_expired' using errcode = 'P0001';
  end if;

  select lower(u.email), u.email_confirmed_at into v_email, v_confirmed
    from auth.users u where u.id = v_uid
     for key share;
  if not found then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  if v_email is distinct from v_inv.email then
    raise exception 'invitation_wrong_account' using errcode = 'P0001';
  end if;
  if v_confirmed is null then
    raise exception 'email_not_confirmed' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.workspace_members m -- nolock: a pre-check for a clear error; the primary key (workspace_id, user_id) refuses a second membership whatever the timing
              where m.workspace_id = v_inv.workspace_id and m.user_id = v_uid) then
    raise exception 'already_member' using errcode = 'P0001';
  end if;

  update public.invitations set accepted_at = now() where id = v_inv.id;
  insert into public.workspace_members (workspace_id, user_id, role)
  values (v_inv.workspace_id, v_uid, 'client');
  return v_inv.workspace_id;
end;
$$;
