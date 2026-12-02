-- M3 issue #60, ADR 0036: the first storage slice. The private deliverables bucket, public.files
-- with its states, add_file and finish_upload. Checked by supabase/tests/database/120_files.test.sql,
-- the catalog gates (000_baseline, 005_policy_matrix, 006_text_columns) and
-- scripts/ci/db-race-check.sh (the race matrix). Deletes (start_delete, finish_delete) are #62's,
-- the type list, cap, quota and hourly limit in add_file #61's, approvals #63's.
--
-- Porchlet's server is the only thing that touches Storage (ADR 0036): a member's session never
-- reaches storage.objects, because the bucket is private and Storage has no policy for any login.
-- Every decision is made here, with the member's own session: add_file authorizes an upload once;
-- the server then stores the bytes at the row's object_path with the secret key, and finish_upload
-- records that they landed.

-- The bucket ----------------------------------------------------------------------------------------
-- Made once; a second run changes nothing. A bucket of that name with other settings stops the
-- migration, so Porchlet never stores files under rules it didn't set (ADR 0036 decision 1).
-- allowed_mime_types is #61's (ADR 0034), set by its own migration.
insert into storage.buckets (id, name, public, file_size_limit)
values ('deliverables', 'deliverables', false, 4194304) -- data-change: ADR 0036 one new bucket row, 4 MiB cap
on conflict (id) do nothing;

do $$ -- data-change: ADR 0036 reads the bucket row only, to stop on unexpected settings
begin
  if not exists (
       select 1 from storage.buckets b
        where b.id = 'deliverables' and b.name = 'deliverables' and b.public = false
          and b.file_size_limit = 4194304 and b.allowed_mime_types is null) then
    raise exception 'deliverables bucket exists with other settings (ADR 0036)';
  end if;
end $$;

-- The table -----------------------------------------------------------------------------------------
-- One row per file. state (ADR 0036, "The file's states"): storing from add_file until
-- finish_upload sees the object; stored once it has; deleting from #62's start_delete. object_path
-- is generated, the one source of a file's path; the server stores, fetches and removes only at a
-- path that a row read with the member's session gave it (decision 3). uploaded_by has no on
-- delete action, so an account with files can't be deleted until its files are (decision 5).
create table public.files (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  project_id uuid not null,
  kind text not null check (kind in ('deliverable', 'upload')),
  name text not null constraint files_name_text check (private.valid_text(name, 1, 255, false)),
  content_type text not null constraint files_content_type_text check (private.valid_text(content_type, 1, 255, false))
    -- Sent back as the download's Content-Type header, so printable ASCII only (no spaces, no
    -- characters a header can't carry). #61 narrows it to ADR 0034's list.
    constraint files_content_type_ascii check (content_type ~ '^[!-~]+$'),
  size_bytes bigint not null check (size_bytes >= 0),
  state text not null default 'storing' check (state in ('storing', 'stored', 'deleting')),
  uploaded_by uuid not null references auth.users (id),
  created_at timestamptz not null default now(),
  object_path text not null generated always as
    (workspace_id::text || '/' || project_id::text || '/' || id::text) stored,
  foreign key (project_id, workspace_id) references public.projects (id, workspace_id) on delete restrict
);
create index files_project_id_idx on public.files (project_id, created_at);
create index files_workspace_id_idx on public.files (workspace_id);
create index files_uploaded_by_idx on public.files (uploaded_by);

-- Members of the workspace read its files (set-based, as every M2 policy). No write grants: rows
-- are written only by the functions below (ADR 0006).
alter table public.files enable row level security;
grant select on public.files to authenticated;
create policy files_select_member on public.files
  for select to authenticated
  using (workspace_id in (select private.member_workspace_ids()));

-- Functions the app calls (RPC) ----------------------------------------------------------------------

-- A member adds a file to an active project of their workspace: the row, in state storing, before
-- any byte is stored. Returns its id and object_path, the only path the server stores at. The
-- upload is authorized here, once (ADR 0036 decision 2): the caller's account, the workspace and
-- the membership are locked by member_role_locked (ADR 0044), then the workspace row (for no key
-- update: #61's quota and hourly limit count under it, as create_invitation's caps do), then the
-- project row is share-locked and its status read. Archiving the project or removing the member
-- waits for this call to commit, and a call that waited on either re-reads and refuses. kind comes
-- from the role and uploaded_by from the session; the name and type pass the text rule in the row.
create function public.add_file(p_project_id uuid, p_name text, p_size_bytes bigint, p_content_type text)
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
  if v_uid is null or p_project_id is null then
    raise exception 'not_allowed' using errcode = '42501';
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

  insert into public.files as f (workspace_id, project_id, kind, name, content_type, size_bytes, uploaded_by)
  values (v_workspace_id, p_project_id, case when v_role = 'owner' then 'deliverable' else 'upload' end,
          p_name, p_content_type, p_size_bytes, v_uid)
  returning f.id, f.object_path into file_id, object_path;
  return next;
end;
$$;

-- The uploader records that the server's store landed: storing becomes stored when an object of
-- exactly size_bytes is at the row's object_path in the deliverables bucket (storage-api writes
-- the size into metadata). Under the row lock, by compare-and-set (decision 6). It checks no
-- membership and no project status: the upload was authorized at add_file, and this only records
-- a fact that only the server, holding the secret key, can make true. Every refusal leaves the row
-- as it is; a storing row ends only through #62's delete after the 15-minute store lease.
create function public.finish_upload(p_file_id uuid) returns void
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

revoke all on function public.add_file(uuid, text, bigint, text), public.finish_upload(uuid)
  from public, anon, authenticated;
grant execute on function public.add_file(uuid, text, bigint, text), public.finish_upload(uuid)
  to authenticated;
