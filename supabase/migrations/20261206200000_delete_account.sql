-- M4 issue #115, ADR 0052, spec #104 D9, US10, US11: a person deletes their own account. Checked by
-- supabase/tests/database/190_delete_account.test.sql and supabase/tests/race/190_delete_account.sh.
--
-- 1. The four references to auth.users that outlive an account become nullable and `on delete set
--    null`: files.uploaded_by, approvals.client_id, workspaces.created_by, invitations.invited_by.
--    The pages show "a former member" for a null one. approvals had primary key (file_id,
--    client_id), which can't hold a null client_id, so it becomes a unique constraint: nulls are
--    distinct, so a file keeps every decision of a former client, and set_approval's `on conflict
--    (file_id, client_id)` still finds one row per client (a null never equals anything, and no
--    call writes a null client).
-- 2. public.delete_account(): deletes the caller's auth.users row; profile, memberships, sessions
--    and factors go by cascade. Refuses an owner (owns_workspace) and the instance admin
--    (is_instance_admin), so no workspace is left without an owner and the instance keeps its admin.
-- 3. A null uploaded_by is a new state, so `uploaded_by <> v_uid` (null, not true) no longer
--    refuses: finish_upload and start_delete compare with `is distinct from`, as the checks that
--    mean "not the uploader" always should. Without it, any member could delete a former
--    member's upload, and anyone signed in could finish its upload.
-- 4. accept_invitation locks the caller's account row, as every function that writes for the
--    caller does (member_role_locked), and answers not_allowed when it is gone: an accept racing a
--    delete_account must not run into the foreign key (race check delete_account_vs_accept).

-- The references -----------------------------------------------------------------------------------
alter table public.files drop constraint files_uploaded_by_fkey;
alter table public.files alter column uploaded_by drop not null;
alter table public.files add constraint files_uploaded_by_fkey
  foreign key (uploaded_by) references auth.users (id) on delete set null;

alter table public.workspaces drop constraint workspaces_created_by_fkey;
alter table public.workspaces alter column created_by drop not null;
alter table public.workspaces add constraint workspaces_created_by_fkey
  foreign key (created_by) references auth.users (id) on delete set null;

alter table public.invitations drop constraint invitations_invited_by_fkey;
alter table public.invitations alter column invited_by drop not null;
alter table public.invitations add constraint invitations_invited_by_fkey
  foreign key (invited_by) references auth.users (id) on delete set null;
-- invited_by had no index: the set null scans invitations once per deleted account.
create index invitations_invited_by_idx on public.invitations (invited_by);
-- Same for workspaces.created_by.
create index workspaces_created_by_idx on public.workspaces (created_by);

alter table public.approvals drop constraint approvals_client_id_fkey;
alter table public.approvals drop constraint approvals_pkey;
alter table public.approvals alter column client_id drop not null;
alter table public.approvals add constraint approvals_file_id_client_id_key unique (file_id, client_id);
alter table public.approvals add constraint approvals_client_id_fkey
  foreign key (client_id) references auth.users (id) on delete set null;

-- delete_account -------------------------------------------------------------------------------------
-- The caller's account row is locked first (`for update`: it is deleted below, and a lock that is
-- only upgraded could deadlock with another delete), then the workspaces the caller belongs to in id
-- order, then the memberships, the order a cascading delete takes them (ADR 0044): the cascade then
-- finds every row already locked by this call. A call that waited on the account (accept_invitation,
-- a member_role_locked caller) finds no row and refuses. An owner or the instance admin is refused
-- before anything is deleted.
create function public.delete_account() returns void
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
  delete from auth.users u where u.id = v_uid;
end;
$$;
revoke all on function public.delete_account() from public, anon, authenticated;
grant execute on function public.delete_account() to authenticated;

-- finish_upload: `is distinct from`, as in section 3 above. As in 20261206010000_aal_rules.sql otherwise.
create or replace function public.finish_upload(p_file_id uuid) returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_file record;
begin
  if not private.mfa_ok() then
    raise exception 'mfa_required' using errcode = 'P0001';
  end if;
  if v_uid is null or p_file_id is null then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  select f.id, f.state, f.size_bytes, f.object_path, f.uploaded_by into v_file
    from public.files f
   where f.id = p_file_id
     for no key update;
  if not found or v_file.uploaded_by is distinct from v_uid then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  if v_file.state <> 'storing' then
    raise exception 'upload_not_storing' using errcode = 'P0001';
  end if;
  if not exists (
       select 1 from storage.objects o -- nolock: storage-api inserts the row once the bytes are stored; nothing but the server writes this path, and the file row lock orders this call against #62's delete
        where o.bucket_id = 'deliverables' and o.name = v_file.object_path
          and o.metadata->>'size' = v_file.size_bytes::text) then
    raise exception 'upload_incomplete' using errcode = 'P0001';
  end if;
  update public.files f set state = 'stored' where f.id = p_file_id and f.state = 'storing';
end;
$$;

-- start_delete: `is distinct from`, as in section 3 above. As in 20261206010000_aal_rules.sql otherwise.
create or replace function public.start_delete(p_file_id uuid) returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_workspace_id uuid;
  v_role text;
  v_file record;
begin
  if not private.mfa_ok() then
    raise exception 'mfa_required' using errcode = 'P0001';
  end if;
  if v_uid is null or p_file_id is null then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  -- Finds the file's workspace among the caller's own, so the call never locks another
  -- workspace's rows; the membership and the file are locked and re-read below.
  select f.workspace_id into v_workspace_id
    from public.files f join public.workspace_members m on m.workspace_id = f.workspace_id -- nolock: finds the workspace only; membership and file are locked and re-read below
   where f.id = p_file_id and m.user_id = v_uid;
  if v_workspace_id is null then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  v_role := private.member_role_locked(v_workspace_id);
  if v_role is null then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  if v_role = 'owner' and not private.aal2() then
    raise exception 'mfa_required' using errcode = 'P0001';
  end if;
  perform 1 from public.workspaces w where w.id = v_workspace_id for no key update;
  select f.state, f.uploaded_by, f.created_at, f.object_path into v_file
    from public.files f
   where f.id = p_file_id and f.workspace_id = v_workspace_id
     for update;
  if not found or (v_role <> 'owner' and v_file.uploaded_by is distinct from v_uid) then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  if v_file.state = 'storing' and v_file.created_at > now() - interval '15 minutes' then
    raise exception 'upload_in_progress' using errcode = 'P0001';
  end if;
  update public.files f set state = 'deleting'
   where f.id = p_file_id and f.state in ('storing', 'stored');
  return v_file.object_path;
end;
$$;

-- accept_invitation: the caller's account row is read `for key share` (it was an unlocked read),
-- so that an accept racing delete_account waits for it, finds no row and refuses with not_allowed
-- instead of failing on the foreign key from workspace_members. The invitation row is locked first,
-- as before, so the order is invitation, then account: clear_unconfirmed_signup locks an invitation
-- and then deletes an account, and the same order keeps the two from deadlocking. As in
-- 20261206010000_aal_rules.sql otherwise.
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
