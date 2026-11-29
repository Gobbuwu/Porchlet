-- M3: the private bucket `deliverables`, the files and approvals tables, upload slots, their
-- helpers, grants, RLS, the storage.objects policies and the RPCs start_upload, register_file and
-- set_approval. docs/milestones/M3.md (PR 1), ADR 0033 (storage design) and ADR 0034 (accepted
-- file types). Checked by supabase/tests/database/100_files.test.sql, 110_approvals.test.sql and
-- scripts/ci/db-race-check.sh.
--
-- No storage triggers of our own (design section 4: keeps porchlet-test within SiegeKit's rule).
-- Decision D1 of M2.md: no aal2() here; M4 adds it to every table and storage policy at once.

-- Bucket -----------------------------------------------------------------------------------------
-- Created here, not by the wizard (M3.md D4), so the limits are versioned with the policies.
-- 10 MiB per file. The type list is ADR 0034: no SVG, HTML, XHTML, XML or script types, because
-- storage serves a file as the type it was declared with and an SVG, XHTML or XML file opened
-- inline runs script on the storage origin (M3.md S10, S11, S14). Storage checks the declared
-- type on every upload path (S12). Changing the list is a new migration (docs/settings.md).
-- An existing bucket is never rewritten: if one named deliverables already exists with other
-- settings, the migration stops, so a public or wider bucket can't be kept silently.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('deliverables', 'deliverables', false, 10485760, array[
  'application/pdf',
  'image/png', 'image/jpeg', 'image/webp', 'image/gif',
  'text/plain', 'text/csv',
  'application/zip',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-powerpoint',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'application/vnd.oasis.opendocument.text',
  'application/vnd.oasis.opendocument.spreadsheet',
  'application/vnd.oasis.opendocument.presentation',
  'audio/mpeg',
  'video/mp4'
])
on conflict (id) do nothing;

do $$
declare
  b record;
begin
  select public, file_size_limit, allowed_mime_types into b from storage.buckets where id = 'deliverables';
  if b.public is distinct from false or b.file_size_limit is distinct from 10485760
     or b.allowed_mime_types is distinct from array[
       'application/pdf', 'image/png', 'image/jpeg', 'image/webp', 'image/gif', 'text/plain',
       'text/csv', 'application/zip', 'application/msword',
       'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
       'application/vnd.ms-excel',
       'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
       'application/vnd.ms-powerpoint',
       'application/vnd.openxmlformats-officedocument.presentationml.presentation',
       'application/vnd.oasis.opendocument.text', 'application/vnd.oasis.opendocument.spreadsheet',
       'application/vnd.oasis.opendocument.presentation', 'audio/mpeg', 'video/mp4']::text[] then
    raise exception 'storage bucket deliverables already exists with other settings; fix or remove it first (ADR 0033)';
  end if;
end;
$$;

-- Tables -----------------------------------------------------------------------------------------

-- A file name is shown to people and sent as the download name, never used in a path. Control
-- characters (CR, LF, NUL and the rest) are refused so a name can't break a header (M3.md T9),
-- and so are characters that are invisible or change how the text around them shows, so the name
-- people see is the name the file is saved under ("invoice<RLO>fdp.exe" shows as
-- "invoiceexe.pdf"): every format (Cf), line separator (Zl) and paragraph separator (Zp)
-- character of Unicode 15.1 (bidi controls, zero-width characters, soft hyphen, tag characters
-- and the rest), plus the variation selectors and the invisible fillers (U+034F, U+115F, U+1160,
-- U+3164, U+FFA0, U+180B to U+180F). The list was generated from Python 3's unicodedata (15.1.0).
-- A name may not start or end with a space either, so it can't look empty: any Unicode 15.1
-- space separator (Zs: U+0020, U+00A0, U+1680, U+2000 to U+200A, U+202F, U+205F, U+3000) or the
-- blank Braille pattern U+2800, which also shows as a space. btrim alone strips only U+0020.
create function private.valid_file_name(p text) returns boolean
language sql
immutable
set search_path = ''
as $$
  select p is not null and char_length(p) between 1 and 200 and p !~ '^[\u0020\u00A0\u1680\u2000-\u200A\u202F\u205F\u3000\u2800]' and p !~ '[\u0020\u00A0\u1680\u2000-\u200A\u202F\u205F\u3000\u2800]$' and p !~ '[[:cntrl:]]'
     and p !~ '[\u00AD\u034F\u0600-\u0605\u061C\u06DD\u070F\u0890-\u0891\u08E2\u115F-\u1160\u180B-\u180F\u200B-\u200F\u2028-\u202E\u2060-\u2064\u2066-\u206F\u3164\uFE00-\uFE0F\uFEFF\uFFA0\uFFF9-\uFFFB\U000110BD\U000110CD\U00013430-\U0001343F\U0001BCA0-\U0001BCA3\U0001D173-\U0001D17A\U000E0001\U000E0020-\U000E007F\U000E0100-\U000E01EF]';
$$;

create table public.files (
  id uuid primary key,
  workspace_id uuid not null,
  project_id uuid not null,
  object_path text not null unique,
  -- The storage.objects row that was registered. An object stored at the same path later (the
  -- upload token stays valid for 2 hours and isn't checked against RLS again, M3.md S6) has a new
  -- id, so it isn't readable as this file (ADR 0033, measured).
  object_id uuid not null unique,
  file_name text not null check (private.valid_file_name(file_name)),
  size_bytes bigint not null check (size_bytes >= 0), -- from storage.objects, not from the client
  kind text not null check (kind in ('deliverable', 'client_upload')),
  uploaded_by uuid not null references auth.users (id),
  created_at timestamptz not null default now(),
  -- The project must belong to the same workspace (blocks "my row, your project"). restrict: a
  -- cascade would delete the rows and leave their objects unreadable and unremovable (ADR 0033).
  foreign key (project_id, workspace_id) references public.projects (id, workspace_id) on delete restrict,
  -- the path is made from the row's own ids, so it can't point into another workspace or project
  check (object_path = workspace_id::text || '/' || project_id::text || '/' || id::text)
);
create index files_workspace_id_idx on public.files (workspace_id);
create index files_project_id_idx on public.files (project_id);

-- One current decision per client per deliverable; set only through set_approval.
create table public.approvals (
  file_id uuid not null references public.files (id) on delete cascade,
  user_id uuid not null references auth.users (id),
  decision text not null check (decision in ('approved', 'changes_requested')),
  comment text check (char_length(comment) <= 2000),
  updated_at timestamptz not null default now(),
  primary key (file_id, user_id)
);
create index approvals_user_id_idx on public.approvals (user_id);

-- Every upload start_upload allowed (M3.md D3.1). The storage insert policy accepts only the path
-- of one of the caller's open slots, so nobody uploads outside a slot, even straight to the
-- Storage API. register_file closes the slot. Rows stay for 2 hours so closed slots still count
-- towards the hourly cap; start_upload deletes older ones of the caller and of the workspace. The slot id becomes the
-- file id. Private: no grants, RLS with no policies (ADR 0017).
create table private.upload_slots (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  project_id uuid not null,
  user_id uuid not null references auth.users (id) on delete cascade,
  object_path text not null unique,
  file_name text not null check (private.valid_file_name(file_name)),
  declared_bytes bigint not null check (declared_bytes >= 0),
  created_at timestamptz not null default now(),
  -- the signed upload token lives 7200 s (M3.md S5); the slot lives as long
  expires_at timestamptz not null default now() + interval '2 hours',
  registered_at timestamptz,
  foreign key (project_id, workspace_id) references public.projects (id, workspace_id) on delete cascade,
  check (object_path = workspace_id::text || '/' || project_id::text || '/' || id::text)
);
create index upload_slots_user_id_created_at_idx on private.upload_slots (user_id, created_at);
create index upload_slots_workspace_id_idx on private.upload_slots (workspace_id);
alter table private.upload_slots enable row level security;
revoke all on table private.upload_slots from public, anon, authenticated;

-- Grants -----------------------------------------------------------------------------------------
-- The M0 default privileges leave anon and authenticated with nothing on new tables. Rows are
-- written only through the functions below (ADR 0006), so the API can't choose kind, size_bytes,
-- uploaded_by or another user's approval (M3.md T7, T11).

alter table public.files enable row level security;
alter table public.approvals enable row level security;

grant select, delete on public.files to authenticated;
grant select on public.approvals to authenticated;

-- Helpers ----------------------------------------------------------------------------------------
-- Set-returning, as M2's (ADR 0006: computed once per statement and hashed). security definer
-- so they read the tables without the policies; execute for authenticated only.

-- Paths of the caller's open upload slots in workspaces the caller still belongs to.
create function private.open_upload_paths() returns setof text
language sql
stable
security definer
set search_path = ''
as $$
  select s.object_path
    from private.upload_slots s
    join public.workspace_members m on m.workspace_id = s.workspace_id and m.user_id = s.user_id
   where s.user_id = (select auth.uid()) and s.registered_at is null and s.expires_at > now();
$$;

-- Ids of the registered objects of files in workspaces the caller belongs to (M3.md D3.2: reads
-- need a registered file, so an object without a files row, or stored at a file's path after it
-- was registered, can't be read or signed by anyone).
create function private.readable_object_ids() returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select f.object_id from public.files f
   where f.workspace_id in (select private.member_workspace_ids());
$$;

-- Ids of the registered objects the caller may delete: files they uploaded, and any in workspaces
-- they own (M3.md T10). The same rule as files' delete policy. A delete only reaches rows the
-- select policy shows, so an uploader who left the workspace can't delete (tested; a membership
-- check here would be redundant and couldn't fail any test). Objects never registered aren't
-- included: Storage reads an object before removing it, so the select policy hides them (ADR 0033).
create function private.deletable_object_ids() returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select f.object_id from public.files f
   where f.uploaded_by = (select auth.uid()) or f.workspace_id in (select private.owner_workspace_ids());
$$;

-- valid_file_name is used only by check constraints and the functions below, which run as postgres.
revoke all on function private.valid_file_name(text), private.open_upload_paths(),
  private.readable_object_ids(), private.deletable_object_ids() from public, anon, authenticated;
grant execute on function private.open_upload_paths(), private.readable_object_ids(),
  private.deletable_object_ids() to authenticated;

-- Policies (all permissive, to authenticated) ----------------------------------------------------

create policy files_select_member on public.files
  for select to authenticated
  using (workspace_id in (select private.member_workspace_ids()));
-- The uploader or an owner of the workspace (M3.md T10), and only once the registered object is
-- gone. The select policy limits a delete to members' rows, so an uploader who left can't
-- delete. Storage removes an object only while its row makes it readable, so the object is
-- removed first (through the Storage API with the user's session) and the row after; this rule
-- makes that order the only one, so no delete can leave an object nobody can remove (ADR 0033).
-- A member can read every registered object of their workspace, so `not in` sees it.
create policy files_delete_uploader_or_owner on public.files
  for delete to authenticated
  using (
    (uploaded_by = (select auth.uid()) or workspace_id in (select private.owner_workspace_ids()))
    and object_id not in (select o.id from storage.objects o where o.bucket_id = 'deliverables'));

create policy approvals_select_member on public.approvals
  for select to authenticated
  using (file_id in (select f.id from public.files f));

-- storage.objects: select, insert and delete for deliverables. No update policy, so nothing is
-- overwritten, moved or upserted. No policy for anon.
create policy deliverables_select_registered on storage.objects
  for select to authenticated
  using (bucket_id = 'deliverables' and id in (select private.readable_object_ids()));
create policy deliverables_insert_open_slot on storage.objects
  for insert to authenticated
  with check (bucket_id = 'deliverables' and name in (select private.open_upload_paths()));
create policy deliverables_delete_allowed on storage.objects
  for delete to authenticated
  using (bucket_id = 'deliverables' and id in (select private.deletable_object_ids()));

-- Functions the app calls (RPC) ------------------------------------------------------------------
-- security definer, empty search_path, execute for authenticated only. Errors as in M2: P0001
-- with a stable message key; 42501 not_allowed for anyone not entitled.

-- A member asks to upload a file of p_size_bytes to an active project. Checks the file size limit,
-- a cap of 30 slots per user per hour (counting closed ones), and that the workspace's files plus
-- its open slots plus this one fit its quota. Returns the slot (= future file) id and the path the
-- server then makes a signed upload link for. The workspace row lock and a per-user advisory lock
-- make parallel calls count one after the other, so read committed is required (as in
-- create_invitation).
create function public.start_upload(p_project_id uuid, p_file_name text, p_size_bytes bigint)
returns table (file_id uuid, object_path text)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_ws uuid;
  v_status text;
  v_limit bigint;
  v_quota bigint;
  v_used bigint;
  v_id uuid := gen_random_uuid();
  v_path text;
begin
  select p.workspace_id, p.status into v_ws, v_status from public.projects p where p.id = p_project_id;
  if v_uid is null or v_ws is null or not exists (
       select 1 from public.workspace_members m where m.workspace_id = v_ws and m.user_id = v_uid) then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  if current_setting('transaction_isolation') <> 'read committed' then
    raise exception 'start_upload needs read committed, not %', current_setting('transaction_isolation');
  end if;
  if v_status <> 'active' then
    raise exception 'project_archived' using errcode = 'P0001';
  end if;
  if not private.valid_file_name(p_file_name) then
    raise exception 'invalid_file_name' using errcode = 'P0001';
  end if;
  select b.file_size_limit into v_limit from storage.buckets b where b.id = 'deliverables';
  if p_size_bytes is null or p_size_bytes < 0 or p_size_bytes > v_limit then
    raise exception 'file_too_large' using errcode = 'P0001';
  end if;

  select w.storage_quota_bytes into v_quota from public.workspaces w where w.id = v_ws for no key update;
  perform pg_advisory_xact_lock(hashtextextended('porchlet.upload_slots:' || v_uid::text, 0));

  -- The caller's and this workspace's slots older than 2 hours (expired, and past the hourly cap).
  -- Other users' slots here can be deleted too: registering one takes this workspace's lock first.
  delete from private.upload_slots s
   where (s.user_id = v_uid or s.workspace_id = v_ws) and s.created_at <= now() - interval '2 hours';
  if (select count(*) from private.upload_slots s
       where s.user_id = v_uid and s.created_at > now() - interval '1 hour') >= 30 then
    raise exception 'hourly_upload_limit' using errcode = 'P0001';
  end if;

  v_used := (select coalesce(sum(f.size_bytes), 0) from public.files f where f.workspace_id = v_ws)
          + (select coalesce(sum(s.declared_bytes), 0) from private.upload_slots s
               join public.workspace_members m on m.workspace_id = s.workspace_id and m.user_id = s.user_id
              where s.workspace_id = v_ws and s.registered_at is null and s.expires_at > now());
  if v_used + p_size_bytes > v_quota then
    raise exception 'quota_exceeded' using errcode = 'P0001';
  end if;

  v_path := v_ws::text || '/' || p_project_id::text || '/' || v_id::text;
  insert into private.upload_slots (id, workspace_id, project_id, user_id, object_path, file_name, declared_bytes)
  values (v_id, v_ws, p_project_id, v_uid, v_path, p_file_name, p_size_bytes);

  file_id := v_id;
  object_path := v_path;
  return next;
end;
$$;

-- After the upload, the uploader registers the file. The size and object id come from
-- storage.objects, the kind from the caller's role, the name from the slot. The stored size may
-- not exceed the size declared to start_upload, so a slot's reservation holds. Locks are taken
-- workspace row first, then the slot row, the same order as start_upload (which locks the
-- workspace, then deletes the caller's old slots), so the two can't deadlock; the workspace lock
-- also makes two registrations at the quota edge count one after the other (M3.md T6). Returns
-- the file id.
create function public.register_file(p_object_path text) returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_slot record;
  v_role text;
  v_ws uuid;
  v_size bigint;
  v_object uuid;
  v_quota bigint;
begin
  if v_uid is null then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  if current_setting('transaction_isolation') <> 'read committed' then
    raise exception 'register_file needs read committed, not %', current_setting('transaction_isolation');
  end if;
  select s.workspace_id into v_ws from private.upload_slots s
   where s.object_path = p_object_path and s.user_id = v_uid;
  if v_ws is null then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  select w.storage_quota_bytes into v_quota from public.workspaces w where w.id = v_ws for no key update;
  select s.id, s.workspace_id, s.project_id, s.file_name, s.declared_bytes, s.expires_at, s.registered_at
    into v_slot
    from private.upload_slots s
   where s.object_path = p_object_path and s.user_id = v_uid
     for update;
  if not found then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  select m.role into v_role from public.workspace_members m
   where m.workspace_id = v_slot.workspace_id and m.user_id = v_uid;
  if v_role is null then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  if v_slot.registered_at is not null then
    raise exception 'upload_already_registered' using errcode = 'P0001';
  end if;
  if v_slot.expires_at <= now() then
    raise exception 'upload_expired' using errcode = 'P0001';
  end if;
  if (select p.status from public.projects p where p.id = v_slot.project_id) <> 'active' then
    raise exception 'project_archived' using errcode = 'P0001';
  end if;

  select (o.metadata ->> 'size')::bigint, o.id into v_size, v_object
    from storage.objects o
   where o.bucket_id = 'deliverables' and o.name = p_object_path and o.owner_id = v_uid::text;
  if v_size is null then
    raise exception 'upload_missing' using errcode = 'P0001';
  end if;
  if v_size > v_slot.declared_bytes then
    raise exception 'upload_larger_than_declared' using errcode = 'P0001';
  end if;

  if (select coalesce(sum(f.size_bytes), 0) from public.files f
       where f.workspace_id = v_slot.workspace_id) + v_size > v_quota then
    raise exception 'quota_exceeded' using errcode = 'P0001';
  end if;

  insert into public.files (id, workspace_id, project_id, object_path, object_id, file_name, size_bytes, kind, uploaded_by)
  values (v_slot.id, v_slot.workspace_id, v_slot.project_id, p_object_path, v_object, v_slot.file_name, v_size,
          case v_role when 'owner' then 'deliverable' else 'client_upload' end, v_uid);
  update private.upload_slots set registered_at = now() where id = v_slot.id;
  return v_slot.id;
end;
$$;

-- A client of the file's workspace records their decision on a deliverable (M3.md T11). The
-- caller's own id is used; owners, clients' own uploads and archived projects are refused. One row
-- per client per file, replaced on each call. The comment is stored trimmed; it may hold line
-- breaks and any other text, so the approvals UI (PR 3) must show it in its own bidi-isolated
-- element (ADR 0033).
create function public.set_approval(p_file_id uuid, p_decision text, p_comment text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_kind text;
  v_comment text := nullif(btrim(p_comment), '');
begin
  select f.kind into v_kind from public.files f
   where f.id = p_file_id and exists (
     select 1 from public.workspace_members m
      where m.workspace_id = f.workspace_id and m.user_id = v_uid and m.role = 'client');
  if v_uid is null or v_kind is null then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  if v_kind <> 'deliverable' then
    raise exception 'not_a_deliverable' using errcode = 'P0001';
  end if;
  if (select p.status from public.files f join public.projects p on p.id = f.project_id
       where f.id = p_file_id) <> 'active' then
    raise exception 'project_archived' using errcode = 'P0001';
  end if;
  if p_decision is null or p_decision not in ('approved', 'changes_requested') then
    raise exception 'invalid_decision' using errcode = 'P0001';
  end if;
  if char_length(v_comment) > 2000 then
    raise exception 'comment_too_long' using errcode = 'P0001';
  end if;
  insert into public.approvals (file_id, user_id, decision, comment)
  values (p_file_id, v_uid, p_decision, v_comment)
  on conflict (file_id, user_id) do update
    set decision = excluded.decision, comment = excluded.comment, updated_at = now();
end;
$$;

revoke all on function public.start_upload(uuid, text, bigint), public.register_file(text),
  public.set_approval(uuid, text, text) from public, anon, authenticated;
grant execute on function public.start_upload(uuid, text, bigint), public.register_file(text),
  public.set_approval(uuid, text, text) to authenticated;
