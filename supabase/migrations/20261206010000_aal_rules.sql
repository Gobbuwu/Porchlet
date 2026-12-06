-- M4 issue #110, ADR 0050 decisions 1 to 3, spec #104 D2 and D3: the AAL rules in the database.
-- Checked by supabase/tests/database/170_aal.test.sql and 175_aal_catalog.test.sql.
--
-- 1. private.aal2() and private.mfa_ok(). aal2() is true for a session whose JWT says aal2 (a TOTP
--    code was entered). mfa_ok() is true at aal2, and also for a user with no verified factor: a
--    user who never enrolled is not asked for a code (clients choose; owners must, through aal2()).
-- 2. A restrictive policy <table>_mfa_ok on every table in public: a user with a verified factor
--    reads and writes nothing at aal1. Every public definer function that authenticated can run
--    starts with the same check and raises mfa_required (P0001), except rate_limit_take and
--    rate_limit_release (key-gated, called by anon, ADR 0022), which this migration does not touch.
-- 3. The owner checks require aal2(): the owner policies and the owner branches of create_workspace,
--    create_invitation, add_file, start_delete and finish_delete. A function raises mfa_required; a
--    policy refuses as before (0 rows, or 42501 on insert). Reads by owners (invitations_select_owner)
--    need no aal2(): the restrictive policy covers an owner who enrolled.
-- A table or definer function added later needs the same; 175_aal_catalog.test.sql fails without it.
-- The functions below are written out in full, as they stood in the migration named above each,
-- plus the checks.

-- The helpers -------------------------------------------------------------------------------------
-- Definer, so that mfa_ok can read auth.mfa_factors; both stable, empty search_path, executable by
-- authenticated (the policies and functions call them as the caller). Not for anon.
create function private.aal2() returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((select auth.jwt()) ->> 'aal', '') = 'aal2';
$$;

create function private.mfa_ok() returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select private.aal2() or not exists (
    select 1 from auth.mfa_factors f -- nolock: the caller's own factors, read to decide this call only; the JWT's aal claim is what the session proved, and a factor verified or removed meanwhile changes the next call, not this one
     where f.user_id = (select auth.uid()) and f.status = 'verified');
$$;

revoke all on function private.aal2(), private.mfa_ok() from public, anon, authenticated;
grant execute on function private.aal2(), private.mfa_ok() to authenticated;

-- The restrictive policy on every table in public ----------------------------------------------------
create policy profiles_mfa_ok on public.profiles
  as restrictive for all to authenticated using ((select private.mfa_ok())) with check ((select private.mfa_ok()));
create policy workspaces_mfa_ok on public.workspaces
  as restrictive for all to authenticated using ((select private.mfa_ok())) with check ((select private.mfa_ok()));
create policy workspace_members_mfa_ok on public.workspace_members
  as restrictive for all to authenticated using ((select private.mfa_ok())) with check ((select private.mfa_ok()));
create policy invitations_mfa_ok on public.invitations
  as restrictive for all to authenticated using ((select private.mfa_ok())) with check ((select private.mfa_ok()));
create policy projects_mfa_ok on public.projects
  as restrictive for all to authenticated using ((select private.mfa_ok())) with check ((select private.mfa_ok()));
create policy files_mfa_ok on public.files
  as restrictive for all to authenticated using ((select private.mfa_ok())) with check ((select private.mfa_ok()));
create policy approvals_mfa_ok on public.approvals
  as restrictive for all to authenticated using ((select private.mfa_ok())) with check ((select private.mfa_ok()));

-- aal2() on the owner policies ------------------------------------------------------------------------
-- As in 20261125010000_workspaces.sql (and 20261125050000 for invitations_delete_owner), plus aal2().
-- A client leaving (the second branch of the members delete) needs no aal2().
alter policy workspaces_update_owner on public.workspaces
  using (id in (select private.owner_workspace_ids()) and (select private.aal2()))
  with check (id in (select private.owner_workspace_ids()) and (select private.aal2()));
alter policy workspace_members_delete_owner_or_self on public.workspace_members
  using (
    (workspace_id in (select private.owner_workspace_ids()) and user_id <> (select auth.uid()) and (select private.aal2()))
    or (user_id = (select auth.uid()) and role = 'client'));
alter policy invitations_delete_owner on public.invitations
  using (workspace_id in (select private.owner_workspace_ids()) and accepted_at is null and (select private.aal2()));
alter policy projects_insert_owner on public.projects
  with check (workspace_id in (select private.owner_workspace_ids()) and (select private.aal2()));
alter policy projects_update_owner on public.projects
  using (workspace_id in (select private.owner_workspace_ids()) and (select private.aal2()))
  with check (workspace_id in (select private.owner_workspace_ids()) and (select private.aal2()));
alter policy projects_delete_owner on public.projects
  using (workspace_id in (select private.owner_workspace_ids()) and (select private.aal2()));

-- The definer functions -----------------------------------------------------------------------------
-- Grants stay as the earlier migrations set them (create or replace keeps them).

-- is_instance_admin: was a sql function, which can't raise; plpgsql now. As in
-- 20261125020000_is_instance_admin.sql otherwise.
create or replace function public.is_instance_admin() returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not private.mfa_ok() then
    raise exception 'mfa_required' using errcode = 'P0001';
  end if;
  return exists (
    select 1 from private.instance i
     where i.admin_user_id is not null and i.admin_user_id = (select auth.uid()));
end;
$$;

-- create_workspace: the owner branch (the instance admin creates a workspace and becomes its owner)
-- needs AAL2. As in 20261125010000_workspaces.sql otherwise.
create or replace function public.create_workspace(p_name text) returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_id uuid;
begin
  if not private.mfa_ok() then
    raise exception 'mfa_required' using errcode = 'P0001';
  end if;
  if v_uid is null or not exists (
       select 1 from private.instance i where i.admin_user_id = v_uid) then -- nolock: the instance admin row, changed only by SQL as postgres (scripts/dev/make-admin.sql); the call only creates a new workspace
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  if not private.aal2() then
    raise exception 'mfa_required' using errcode = 'P0001';
  end if;
  insert into public.workspaces (name, created_by) values (p_name, v_uid) returning id into v_id;
  insert into public.workspace_members (workspace_id, user_id, role) values (v_id, v_uid, 'owner');
  return v_id;
end;
$$;


-- create_invitation: an owner at AAL1 gets mfa_required, after the owner check (so a non-owner still
-- gets not_allowed). As in 20261201230000_lock_checked_rows.sql otherwise.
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
  if not private.mfa_ok() then
    raise exception 'mfa_required' using errcode = 'P0001';
  end if;
  if v_uid is null or p_workspace_id is null
     or private.member_role_locked(p_workspace_id) is distinct from 'owner' then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  if not private.aal2() then
    raise exception 'mfa_required' using errcode = 'P0001';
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


-- accept_invitation: mfa_ok only (the invited person is a client). As in 20261125010000_workspaces.sql.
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
    from auth.users u where u.id = v_uid; -- nolock: the caller's own account; the invitation row is already locked, and a change the caller makes meanwhile is ordered after the accept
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


-- list_workspace_members: mfa_ok only (a read). As in 20261125010000_workspaces.sql.
create or replace function public.list_workspace_members(p_workspace_id uuid)
returns table (user_id uuid, role text, display_name text, email text, joined_at timestamptz)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not private.mfa_ok() then
    raise exception 'mfa_required' using errcode = 'P0001';
  end if;
  if p_workspace_id is null or not private.is_owner(p_workspace_id) then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  return query
    select m.user_id, m.role, coalesce(p.display_name, ''), u.email::text, m.created_at
      from public.workspace_members m
      join auth.users u on u.id = m.user_id
      left join public.profiles p on p.id = m.user_id
     where m.workspace_id = p_workspace_id
     order by m.created_at, m.user_id;
end;
$$;


-- clear_unconfirmed_signup: mfa_ok only (ADR 0050 decision 3 does not list it among the owner branches).
-- As in 20261201230000_lock_checked_rows.sql.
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
  if not private.mfa_ok() then
    raise exception 'mfa_required' using errcode = 'P0001';
  end if;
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


-- add_file: an owner's upload (a deliverable) needs AAL2; a client's does not. The check follows the
-- membership lock, which gives the role. As in 20261202020000_upload_limits.sql otherwise.
create or replace function public.add_file(p_project_id uuid, p_name text, p_size_bytes bigint, p_content_type text)
returns table (file_id uuid, object_path text)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_workspace_id uuid;
  v_role text;
  v_status text;
begin
  if not private.mfa_ok() then
    raise exception 'mfa_required' using errcode = 'P0001';
  end if;
  if v_uid is null or p_project_id is null then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  if current_setting('transaction_isolation') <> 'read committed' then
    raise exception 'add_file needs read committed, not %', current_setting('transaction_isolation');
  end if;
  -- Finds the project's workspace among the caller's own, so the call never locks another
  -- workspace's rows; both rows are locked and re-read below.
  select p.workspace_id into v_workspace_id
    from public.projects p join public.workspace_members m on m.workspace_id = p.workspace_id -- nolock: finds the workspace only; membership and project are locked and re-read below
   where p.id = p_project_id and m.user_id = v_uid;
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
  select p.status into v_status
    from public.projects p
   where p.id = p_project_id and p.workspace_id = v_workspace_id
     for share;
  if v_status is null then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  if v_status <> 'active' then
    raise exception 'project_archived' using errcode = 'P0001';
  end if;

  if p_content_type is null or not p_content_type = any (private.allowed_file_types()) then
    raise exception 'type_not_allowed' using errcode = 'P0001';
  end if;
  if p_size_bytes is null or p_size_bytes > 4194304 then
    raise exception 'file_too_large' using errcode = 'P0001';
  end if;
  if (select coalesce(sum(f.size_bytes), 0) from public.files f -- nolock: under the workspace row lock, which every add_file for this workspace takes; only add_file adds rows
       where f.workspace_id = v_workspace_id) + p_size_bytes > 200000000 then
    raise exception 'quota_exceeded' using errcode = 'P0001';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('porchlet.file_uploads:' || v_uid::text, 0));
  delete from private.file_uploads u
   where u.user_id = v_uid and u.created_at <= now() - interval '1 hour';
  if (select count(*) from private.file_uploads u where u.user_id = v_uid) >= 30 then -- nolock: under the per-account advisory lock; only this function adds rows
    raise exception 'upload_rate_limited' using errcode = 'P0001';
  end if;

  insert into public.files as f (workspace_id, project_id, kind, name, content_type, size_bytes, uploaded_by)
  values (v_workspace_id, p_project_id, case when v_role = 'owner' then 'deliverable' else 'upload' end,
          p_name, p_content_type, p_size_bytes, v_uid)
  returning f.id, f.object_path into file_id, object_path;
  insert into private.file_uploads (user_id) values (v_uid);
  return next;
end;
$$;


-- finish_upload: mfa_ok only. As in 20261202010000_files.sql.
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
  if not found or v_file.uploaded_by <> v_uid then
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


-- start_delete: an owner's delete needs AAL2; the uploader's own delete does not. As in
-- 20261202030000_file_deletes.sql otherwise.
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
  if not found or (v_role <> 'owner' and v_file.uploaded_by <> v_uid) then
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


-- finish_delete: an owner of the file's workspace below AAL2 gets mfa_required, whatever the file's
-- state; anyone else keeps the old answers. As in 20261202030000_file_deletes.sql otherwise.
create or replace function public.finish_delete(p_file_id uuid) returns void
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
  select f.state, f.object_path, f.workspace_id into v_file
    from public.files f
   where f.id = p_file_id
     for update;
  if found and not private.aal2() and private.is_owner(v_file.workspace_id) then
    raise exception 'mfa_required' using errcode = 'P0001';
  end if;
  if not found or v_file.state <> 'deleting' then
    return;
  end if;
  if exists (
       select 1 from storage.objects o -- nolock: only the server writes this path, and nothing stores at a deleting row's path; the file row lock orders this call against start_delete
        where o.bucket_id = 'deliverables' and o.name = v_file.object_path) then
    raise exception 'delete_incomplete' using errcode = 'P0001';
  end if;
  delete from public.files f where f.id = p_file_id and f.state = 'deleting';
end;
$$;


-- set_approval: mfa_ok only (a client's decision). As in 20261205010000_approvals.sql.
create or replace function public.set_approval(p_file_id uuid, p_decision text, p_comment text) returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_workspace_id uuid;
  v_project_id uuid;
  v_role text;
  v_status text;
  v_file record;
begin
  if not private.mfa_ok() then
    raise exception 'mfa_required' using errcode = 'P0001';
  end if;
  if v_uid is null or p_file_id is null then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  -- Finds the file's workspace among the caller's own, so the call never locks another workspace's
  -- rows; the membership, the project and the file are locked and re-read below.
  select f.workspace_id, f.project_id into v_workspace_id, v_project_id
    from public.files f join public.workspace_members m on m.workspace_id = f.workspace_id -- nolock: finds the workspace and project only; membership, project and file are locked and re-read below
   where f.id = p_file_id and m.user_id = v_uid;
  if v_workspace_id is null then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  v_role := private.member_role_locked(v_workspace_id);
  if v_role is distinct from 'client' then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  if p_decision is null or p_decision not in ('approved', 'changes_requested') then
    raise exception 'invalid_decision' using errcode = 'P0001';
  end if;
  select p.status into v_status
    from public.projects p
   where p.id = v_project_id and p.workspace_id = v_workspace_id
     for share;
  select f.kind, f.state into v_file
    from public.files f
   where f.id = p_file_id and f.workspace_id = v_workspace_id
     for share;
  if v_status is null or not found then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  if v_status <> 'active' then
    raise exception 'project_archived' using errcode = 'P0001';
  end if;
  if v_file.kind <> 'deliverable' then
    raise exception 'not_a_deliverable' using errcode = 'P0001';
  end if;
  if v_file.state <> 'stored' then
    raise exception 'file_not_stored' using errcode = 'P0001';
  end if;
  insert into public.approvals as a (file_id, client_id, decision, comment)
  values (p_file_id, v_uid, p_decision, p_comment)
  on conflict (file_id, client_id)
  do update set decision = excluded.decision, comment = excluded.comment, updated_at = now();
end;
$$;

