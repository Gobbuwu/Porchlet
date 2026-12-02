-- M3 issue #61, ADR 0036 decision 2 and ADR 0034: the limits on every upload, all decided in
-- add_file with the member's own session. The type list (exact, also set on the bucket as a
-- second layer), the 4 MiB cap, 200 MB per workspace and 30 uploads an hour per account. Checked
-- by supabase/tests/database/130_upload_limits.test.sql and scripts/ci/db-race-check.sh (9-11).

-- The bucket's type list ---------------------------------------------------------------------------
-- ADR 0034's 19 types. Set once, only on the bucket #60's migration made (no list yet); a second
-- run changes nothing. A bucket with any other list stops the migration (ADR 0036 decision 1).
update storage.buckets b -- data-change: ADR 0034 sets the type list on the one bucket row #60 made
   set allowed_mime_types = array[
         'application/pdf', 'text/plain', 'text/csv', 'application/msword',
         'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
         'application/vnd.ms-excel', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
         'application/vnd.ms-powerpoint',
         'application/vnd.openxmlformats-officedocument.presentationml.presentation',
         'application/vnd.oasis.opendocument.text', 'application/vnd.oasis.opendocument.spreadsheet',
         'application/vnd.oasis.opendocument.presentation',
         'image/png', 'image/jpeg', 'image/webp', 'image/gif',
         'application/zip', 'audio/mpeg', 'video/mp4']
 where b.id = 'deliverables' and b.allowed_mime_types is null;

do $$ -- data-change: ADR 0034 reads the bucket row only, to stop on unexpected settings
begin
  if not exists (
       select 1 from storage.buckets b
        where b.id = 'deliverables' and b.public = false and b.file_size_limit = 4194304
          and cardinality(b.allowed_mime_types) = 19) then
    raise exception 'deliverables bucket has other settings than ADR 0034 and 0036 set';
  end if;
end $$;

-- The hourly log -------------------------------------------------------------------------------------
-- Every upload add_file accepted, kept when the file is deleted, so that deleting and uploading
-- again can't get around the hourly limit (as private.invitation_sends). add_file deletes the
-- caller's rows older than an hour. Private: no grants, RLS with no policies (ADR 0017).
create table private.file_uploads (
  id bigint generated always as identity primary key,
  user_id uuid not null,
  created_at timestamptz not null default now()
);
create index file_uploads_user_id_created_at_idx on private.file_uploads (user_id, created_at);
alter table private.file_uploads enable row level security;
revoke all on table private.file_uploads from public, anon, authenticated;

-- add_file, with the limits ----------------------------------------------------------------------------
-- As #60's, plus, once the caller may upload into an active project: the type, compared exactly
-- with ADR 0034's list (no case folding, no parameters; Storage's own check is looser, S12); the
-- size against the 4 MiB cap; the workspace's quota, the sum of size_bytes over its rows in every
-- state, under the workspace row lock that every add_file for it takes; and the caller's uploads
-- in the last hour, under a per-account advisory lock, since one account uploads into several
-- workspaces. Refusals are not logged. Read committed only: the counts must see what the calls
-- they queued behind committed.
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

  if p_content_type is null or not p_content_type = any (array[
       'application/pdf', 'text/plain', 'text/csv', 'application/msword',
       'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
       'application/vnd.ms-excel', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
       'application/vnd.ms-powerpoint',
       'application/vnd.openxmlformats-officedocument.presentationml.presentation',
       'application/vnd.oasis.opendocument.text', 'application/vnd.oasis.opendocument.spreadsheet',
       'application/vnd.oasis.opendocument.presentation',
       'image/png', 'image/jpeg', 'image/webp', 'image/gif',
       'application/zip', 'audio/mpeg', 'video/mp4']) then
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
