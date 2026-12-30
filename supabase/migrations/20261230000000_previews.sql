-- M7 issue #302, ADR 0074: preview pictures and small copies. Each is a row in public.files that
-- points at what it was made from, so storing, quota, download, backup and delete need nothing new.
-- add_file decides who may add one; set_approval never accepts one; start_delete refuses a file
-- that still has one. Checked by supabase/tests/database/302_previews.test.sql and
-- supabase/tests/race/302_previews.sh.

alter table public.files add column preview_of uuid;
alter table public.files add constraint files_preview_of_fkey
  foreign key (preview_of) references public.files (id) on delete restrict;
alter table public.files drop constraint files_kind_check;
alter table public.files add constraint files_kind_check check (kind in ('deliverable', 'upload', 'preview', 'small'));
alter table public.files add constraint files_picture_of check ((kind in ('preview', 'small')) = (preview_of is not null));
create unique index files_picture_key on public.files (preview_of, kind) where preview_of is not null;

-- A plain upload. The mfa check is repeated because every definer function a member can call has
-- its own (175_aal_catalog).
-- It stands before the function it calls because the planted-case check (ADR 0049) reads definitions
-- by name, so the last add_file in this file must be the one that holds the rules.
create or replace function public.add_file(p_project_id uuid, p_name text, p_size_bytes bigint, p_content_type text)
returns table (file_id uuid, object_path text)
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not private.mfa_ok() then
    raise exception 'mfa_required' using errcode = 'P0001';
  end if;
  return query
    select a.file_id, a.object_path
      from public.add_file(p_project_id, p_name, p_size_bytes, p_content_type, null::uuid, null::text) a;
end;
$$;

-- add_file: the upload of #61 and, with p_preview_of and p_picture, a picture of a stored file.
create or replace function public.add_file(p_project_id uuid, p_name text, p_size_bytes bigint, p_content_type text, p_preview_of uuid, p_picture text)
 RETURNS TABLE(file_id uuid, object_path text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_workspace_id uuid;
  v_role text;
  v_status text;
  v_picture boolean := p_preview_of is not null or p_picture is not null;
  v_target record;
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

  if v_picture then
    if p_preview_of is null or p_picture is null or p_picture not in ('preview', 'small') then
      raise exception 'preview_not_allowed' using errcode = 'P0001';
    end if;
    if v_role <> 'owner' then
      raise exception 'not_allowed' using errcode = '42501';
    end if;
    select f.kind, f.content_type, f.state into v_target
      from public.files f
     where f.id = p_preview_of and f.project_id = p_project_id and f.workspace_id = v_workspace_id
       for share;
    if not found then
      raise exception 'not_allowed' using errcode = '42501';
    end if;
  end if;

  if p_content_type is null or not p_content_type = any (case p_picture
       when 'preview' then array['image/png', 'image/jpeg', 'image/webp', 'image/gif']
       when 'small' then array['image/jpeg', 'image/webp']
       else private.allowed_file_types() end) then
    raise exception 'type_not_allowed' using errcode = 'P0001';
  end if;
  -- A preview belongs to a deliverable that can't show itself; a small copy to an image that can.
  if v_picture then
    if v_target.state <> 'stored'
       or (p_picture = 'preview' and (v_target.kind <> 'deliverable' or v_target.content_type like 'image/%'))
       or (p_picture = 'small' and not (v_target.kind = 'preview'
             or (v_target.kind = 'deliverable' and v_target.content_type like 'image/%')))
       or exists (select 1 from public.files f -- nolock: under the workspace row lock, which every add_file for this workspace takes
                   where f.preview_of = p_preview_of and f.kind = p_picture) then
      raise exception 'preview_not_allowed' using errcode = 'P0001';
    end if;
  end if;
  if p_size_bytes is null or p_size_bytes > (case when p_picture = 'small' then 100000 else 4194304 end) then
    raise exception 'file_too_large' using errcode = 'P0001';
  end if;
  if (select coalesce(sum(f.size_bytes), 0) from public.files f -- nolock: under the workspace row lock, which every add_file for this workspace takes; only add_file adds rows
       where f.workspace_id = v_workspace_id) + p_size_bytes > 200000000 then
    raise exception 'quota_exceeded' using errcode = 'P0001';
  end if;

  -- A small copy comes with its picture's upload, so it isn't one of the hour's uploads (ADR 0074).
  if p_picture is distinct from 'small' then
    perform pg_advisory_xact_lock(hashtextextended('porchlet.file_uploads:' || v_uid::text, 0));
    delete from private.file_uploads u
     where u.user_id = v_uid and u.created_at <= now() - interval '1 hour';
    if (select count(*) from private.file_uploads u where u.user_id = v_uid) >= 30 then -- nolock: under the per-account advisory lock; only this function adds rows
      raise exception 'upload_rate_limited' using errcode = 'P0001';
    end if;
  end if;

  insert into public.files as f (workspace_id, project_id, kind, name, content_type, size_bytes, uploaded_by, preview_of)
  values (v_workspace_id, p_project_id, coalesce(p_picture, case when v_role = 'owner' then 'deliverable' else 'upload' end),
          p_name, p_content_type, p_size_bytes, v_uid, p_preview_of)
  returning f.id, f.object_path into file_id, object_path;
  if p_picture is distinct from 'small' then
    insert into private.file_uploads (user_id) values (v_uid);
  end if;
  return next;
end;
$$;

revoke all on function public.add_file(uuid, text, bigint, text, uuid, text) from public, anon, authenticated;
grant execute on function public.add_file(uuid, text, bigint, text, uuid, text) to authenticated;

create or replace function public.start_delete(p_file_id uuid)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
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
  select f.state, f.uploaded_by, f.created_at, f.object_path, f.preview_of into v_file
    from public.files f
   where f.id = p_file_id and f.workspace_id = v_workspace_id
     for update;
  if not found then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  -- A picture goes with its file, so the rule is the file's: who uploaded the picture doesn't count,
  -- or an owner who is a client now could still remove what clients review (ADR 0074).
  if v_file.preview_of is not null then
    select case when g.id is null then p.uploaded_by else g.uploaded_by end into v_file.uploaded_by
      from public.files p left join public.files g on g.id = p.preview_of -- nolock: under the workspace row lock, which every add and delete of this workspace's files takes
     where p.id = v_file.preview_of;
  end if;
  if v_role <> 'owner' and v_file.uploaded_by is distinct from v_uid then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  if v_file.state = 'storing' and v_file.created_at > now() - interval '15 minutes' then
    raise exception 'upload_in_progress' using errcode = 'P0001';
  end if;
  -- Pictures go first (ADR 0074): refused here, before the object is removed, so a file never loses
  -- its bytes while the foreign key still holds its row. add_file takes the same workspace lock.
  if exists (select 1 from public.files f where f.preview_of = p_file_id) then -- nolock: under the workspace row lock, which every add_file for this workspace takes
    raise exception 'file_has_pictures' using errcode = 'P0001';
  end if;
  update public.files f set state = 'deleting'
   where f.id = p_file_id and f.state in ('storing', 'stored');
  return v_file.object_path;
end;
$$;

create or replace function public.set_approval(p_file_id uuid, p_decision text, p_comment text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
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
  select f.kind, f.state, f.preview_of into v_file
    from public.files f
   where f.id = p_file_id and f.workspace_id = v_workspace_id
     for share;
  if v_status is null or not found then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  if v_status <> 'active' then
    raise exception 'project_archived' using errcode = 'P0001';
  end if;
  -- A picture stands for a deliverable and is never one (ADR 0074).
  if v_file.preview_of is not null then
    raise exception 'not_allowed' using errcode = '42501';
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
