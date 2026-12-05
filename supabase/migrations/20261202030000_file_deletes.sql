-- M3 issue #62, ADR 0036 decision 5: deleting a file, authorized once. start_delete decides with
-- the member's session and moves the row to deleting; the server then removes the object with the
-- secret key; finish_delete deletes the row once no object is at its path. Checked by
-- supabase/tests/database/140_file_deletes.test.sql and scripts/ci/db-race-check.sh (the race
-- matrix rows for both, checks 12 and 13). No delete grant or policy on files: these two
-- functions are the only way a row goes.

-- The uploader while still a member, or an owner of the workspace, starts deleting a file; returns
-- its object_path, the only path the server removes. Under the account, workspace and membership
-- locks of member_role_locked (ADR 0044), then the workspace row (as add_file, so a quota count
-- and a delete queue), then the file row for update. A stored row becomes deleting; a deleting row
-- is a retry (same rule, nothing changes); a storing row only once its store lease (15 minutes
-- after add_file, by the database clock) has passed, since a store sent before then may still
-- land (decision 2). Archiving the project doesn't stop deletes. The delete is authorized when
-- this commits: removing the member afterwards doesn't undo it.
create function public.start_delete(p_file_id uuid) returns text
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

-- Records that a deleting file's object is gone: deletes the row, under its row lock, only from
-- deleting and only when no object is at its path in the deliverables bucket. It checks no
-- membership: the delete was authorized at start_delete, and this records a fact only the server,
-- holding the secret key, can make true (decision 5, F12). With nothing to finish (no row: another
-- delete of the same file finished first; or a row not deleting) it returns and changes nothing,
-- the same answer for any id, so it tells no caller whether a file exists or how it stands. The
-- one refusal, delete_incomplete, leaves the row as it is; deleting again resumes.
create function public.finish_delete(p_file_id uuid) returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_file record;
begin
  if v_uid is null or p_file_id is null then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  select f.state, f.object_path into v_file
    from public.files f
   where f.id = p_file_id
     for update;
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

revoke all on function public.start_delete(uuid), public.finish_delete(uuid) from public, anon, authenticated;
grant execute on function public.start_delete(uuid), public.finish_delete(uuid) to authenticated;
