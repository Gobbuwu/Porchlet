-- M3: the private buckets `uploads` and `deliverables`, the files and approvals tables, upload
-- slots, their helpers, grants, RLS, the storage.objects policies and the RPCs start_upload,
-- check_upload, register_file and set_approval. docs/milestones/M3.md (PR 1), ADR 0033 (storage
-- design), ADR 0034 (accepted file types) and ADR 0035 (quarantine bucket and server copy). Checked by
-- supabase/tests/database/100_files.test.sql, 110_approvals.test.sql, 120_text.test.sql and
-- scripts/ci/db-race-check.sh.
--
-- No storage triggers of our own (design section 4: keeps porchlet-test within SiegeKit's rule).
-- Decision D1 of M2.md: no aal2() here; M4 adds it to every table and storage policy at once.

-- Buckets ----------------------------------------------------------------------------------------
-- Two private buckets (ADR 0035). Clients never write the bucket that holds the files, so nothing
-- about how Storage handles client writes (when it checks permissions, how long an upload link
-- lives, which write paths check the type) decides what a member can read.
--   uploads       quarantine: a client may write only the path of one of their live upload slots;
--                 nobody with a login can read, replace or remove anything there.
--   deliverables  the files: no client write rule at all. Porchlet's server, with the secret key,
--                 copies an upload here after counting its bytes; the uploader then registers it
--                 with their own session (register_file).
-- Created here, not by the wizard (M3.md D4), so the limits are versioned with the policies.
-- 10 MiB per file. The type list is ADR 0034: no SVG, HTML, XHTML, XML or script types, because
-- storage serves a file as the type it was stored with and an SVG, XHTML or XML file opened
-- inline runs script on the storage origin (M3.md S10, S11, S14). register_file checks the stored
-- type against the list too. Changing a list is a new migration (docs/settings.md).
-- An existing bucket is never rewritten: if one of these names already exists with other
-- settings, the migration stops, so a public or wider bucket can't be kept silently.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
select b, b, false, 10485760, array[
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
] from unnest(array['uploads', 'deliverables']) b
on conflict (id) do nothing;

do $$
declare
  b record;
begin
  for b in select n, k.public, k.file_size_limit, k.allowed_mime_types
             from unnest(array['uploads', 'deliverables']) n left join storage.buckets k on k.id = n loop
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
      raise exception 'storage bucket % already exists with other settings; fix or remove it first (ADR 0035)', b.n;
    end if;
  end loop;
end;
$$;

-- Tables -----------------------------------------------------------------------------------------

-- Text people type (ADR 0033 decision 9): file names, approval comments, workspace, project and
-- display names all go through valid_text. The rule refuses what causes a concrete problem and
-- accepts everything else (emoji sequences, joiners, every script, code points newer than the
-- database's Unicode tables):
--   anywhere: controls (Cc; multi-line text may hold line feeds between lines), the line and
--     paragraph separators (Zl, Zp), and the bidi controls (Bidi_Control), which make text display
--     in another order than it is stored ("invoice<RLO>fdp.exe" shows as "invoiceexe.pdf");
--   at either end: White_Space or the blank Braille pattern U+2800;
--   text with nothing but blanks and default-ignorable code points (it would look empty).
-- A file name is also sent as the download name (M3.md T9), never used in a path. The classes are
-- explicit code points generated by scripts/dev/file-name-chars.py from Unicode 15.1, so the result
-- is the same under any collation; pgTAP checks every code point against its counts.
create function private.valid_text(p text, p_min integer, p_max integer, p_multiline boolean)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select p is not null and char_length(p) between p_min and p_max
     and (case when p_multiline then replace(p, E'\n', '') else p end) !~ '[\u0001-\u001F\u007F-\u009F\u061C\u200E-\u200F\u2028-\u202E\u2066-\u2069]'
     and p !~ '^[\u0009-\u000D\u0020\u0085\u00A0\u1680\u2000-\u200A\u2028-\u2029\u202F\u205F\u2800\u3000]' and p !~ '[\u0009-\u000D\u0020\u0085\u00A0\u1680\u2000-\u200A\u2028-\u2029\u202F\u205F\u2800\u3000]$'
     and (p = '' or p ~ '[^\u0009-\u000D\u0020\u0085\u00A0\u00AD\u034F\u061C\u115F-\u1160\u1680\u17B4-\u17B5\u180B-\u180F\u2000-\u200F\u2028-\u202F\u205F-\u206F\u2800\u3000\u3164\uFE00-\uFE0F\uFEFF\uFFA0\uFFF0-\uFFF8\U0001BCA0-\U0001BCA3\U0001D173-\U0001D17A\U000E0000-\U000E0FFF]');
$$;

-- Normalizes multi-line text people type before it is checked: CRLF and CR become LF, and blanks
-- (White_Space and U+2800) are trimmed at both ends.
create function private.clean_text(p text) returns text
language sql
immutable
set search_path = ''
as $$
  select regexp_replace(regexp_replace(replace(replace(p, E'\r\n', E'\n'), E'\r', E'\n'),
           '^[\u0009-\u000D\u0020\u0085\u00A0\u1680\u2000-\u200A\u2028-\u2029\u202F\u205F\u2800\u3000]+', ''), '[\u0009-\u000D\u0020\u0085\u00A0\u1680\u2000-\u200A\u2028-\u2029\u202F\u205F\u2800\u3000]+$', '');
$$;

create table public.files (
  id uuid primary key,
  workspace_id uuid not null,
  project_id uuid not null,
  object_path text not null unique,
  -- The deliverables object that was registered. Reads go by this id, not the path, so an object
  -- stored at the path later would not be this file (ADR 0033, measured).
  object_id uuid not null unique,
  file_name text not null check (private.valid_text(file_name, 1, 200, false)),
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
  comment text check (comment is null or private.valid_text(comment, 1, 2000, true)),
  updated_at timestamptz not null default now(),
  primary key (file_id, user_id)
);
create index approvals_user_id_idx on public.approvals (user_id);

-- Every upload start_upload allowed (M3.md D3.1). The uploads bucket's insert policy accepts only
-- the path of one of the caller's live slots, so nobody uploads outside a slot, even straight to
-- the Storage API; register_file closes the slot. A slot reserves its declared size against the
-- quota for 2 hours, the time a client has to finish the upload and register it. An upload link
-- can outlive its slot (Storage sets its life, and a deployment can change it): that only lets a
-- client write once to its own slot's path in the uploads bucket, which nobody can read, and the
-- server leaves a placeholder at a promoted path so the path is never free again (ADR 0035).
-- Rows stay for 24 hours so closed slots still count towards the hourly cap and expired,
-- never-registered ones towards the daily cap; start_upload deletes older ones of the caller and
-- of the workspace. The slot id becomes the file id. Private: no grants, RLS with no policies
-- (ADR 0017).
-- Each membership gets its own id, so an upload slot can be bound to the membership it was made
-- under: a member who leaves and is invited again gets a new id (ADR 0033 decision 8). Existing
-- rows each get one (the default is evaluated per row).
alter table public.workspace_members add column membership_id uuid not null default gen_random_uuid() unique;

create table private.upload_slots (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  project_id uuid not null,
  user_id uuid not null references auth.users (id) on delete cascade,
  object_path text not null unique,
  file_name text not null check (private.valid_text(file_name, 1, 200, false)),
  declared_bytes bigint not null check (declared_bytes >= 0),
  -- The membership the slot was made under (workspace_members.membership_id): the slot is live
  -- only while that membership exists, so leaving ends it for good and a rejoin, a new membership,
  -- doesn't bring it back (upload_slot_live, ADR 0033 decision 8).
  membership_id uuid not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '2 hours',
  registered_at timestamptz,
  -- No foreign key to projects: the rows are the history both upload caps count, so deleting a
  -- project must neither erase them (cascade) nor wait on them (restrict). Only start_upload writes
  -- here, with the workspace taken from the project, and start_upload and register_file refuse a
  -- slot whose project is gone.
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

-- The one definition of a live upload slot (ADR 0033 decision 8): not registered, not expired, and
-- the membership it was made under still exists. Every rule that asks whether a slot is open uses
-- it: upload links, both reservation sums in start_upload, and register_file. Called only by the
-- security definer functions below.
create function private.upload_slot_live(s private.upload_slots) returns boolean
language sql
stable
set search_path = ''
as $$
  select s.registered_at is null and s.expires_at > now()
     and exists (select 1 from public.workspace_members m
                  where m.workspace_id = s.workspace_id and m.user_id = s.user_id
                    and m.membership_id = s.membership_id);
$$;

-- Paths of the caller's live upload slots: the uploads bucket's insert policy (Storage checks it
-- when an upload link is made, and on uploads with the user's session).
create function private.open_upload_paths() returns setof text
language sql
stable
security definer
set search_path = ''
as $$
  select s.object_path
    from private.upload_slots s
   where s.user_id = (select auth.uid()) and private.upload_slot_live(s);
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

-- Ids of the registered objects the caller may delete: files they uploaded in a workspace they still
-- belong to, and any in workspaces they own (M3.md T10). Clients never write the deliverables
-- bucket, so a removed file's path can't be written again by anyone but the server.
-- Every delete rule checks membership itself: Postgres applies select policies to a DELETE only
-- when it reads columns (a WHERE or RETURNING), so a select policy can't stand in for it.
-- Objects never registered aren't included: Storage reads an object before removing it, so the
-- select policy hides them (ADR 0033).
create function private.deletable_object_ids() returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select f.object_id from public.files f
   where ((f.uploaded_by = (select auth.uid()) and f.workspace_id in (select private.member_workspace_ids()))
          or f.workspace_id in (select private.owner_workspace_ids()));
$$;

-- The bucket settings the rules here rest on (ADR 0035): both buckets exist and are private,
-- they share one size limit, and deliverables has a type list. start_upload and register_file
-- read the buckets only through this, share-locked, so a setting changed after the migration (say
-- in the Dashboard) stops uploads and registration rather than open a gap: a public bucket serves
-- every object by path without a login, and the limit and the list are what the size and type
-- checks compare with.
create function private.upload_buckets(out size_limit bigint, out types text[])
language plpgsql
set search_path = ''
as $$
begin
  -- In id order, so two calls lock the rows in the same order (a Dashboard change that updates
  -- both rows in another order can still deadlock with a call, which then fails: closed).
  perform 1 from storage.buckets b where b.id in ('uploads', 'deliverables') order by b.id for share;
  select max(b.file_size_limit), max(b.allowed_mime_types) filter (where b.id = 'deliverables')
    into size_limit, types
    from storage.buckets b where b.id in ('uploads', 'deliverables')
  having count(*) = 2 and bool_and(b.public is false)
     and count(b.file_size_limit) = 2 and count(distinct b.file_size_limit) = 1;
  -- With no row (a bucket missing or public, or no one shared limit) both outputs are null.
  if types is null or cardinality(types) = 0 then
    raise exception 'bucket_misconfigured' using errcode = 'P0001';
  end if;
end;
$$;

-- Nobody calls the helpers directly. open_upload_paths, readable_object_ids and
-- deletable_object_ids back the policies, which run as authenticated, hence their grant; the rest
-- are used by check constraints and by the security definer functions below.
revoke all on function private.valid_text(text, integer, integer, boolean), private.clean_text(text),
  private.upload_slot_live(private.upload_slots), private.open_upload_paths(),
  private.readable_object_ids(), private.deletable_object_ids(), private.upload_buckets()
  from public, anon, authenticated;
grant execute on function private.open_upload_paths(), private.readable_object_ids(),
  private.deletable_object_ids() to authenticated;
-- valid_text also backs check constraints, and a check constraint runs as the writing role: the
-- user (authenticated) or the server with the secret key (service_role). It reads no data.
grant execute on function private.valid_text(text, integer, integer, boolean) to authenticated, service_role;

-- Text checks on M1 and M2 tables (ADR 0033 decision 9). Their length checks stay; these add the
-- characters and the blank ends. The migration changes no stored name: if a name stored before the
-- rule breaks it, the migration stops and lists those rows by table and id, nothing is applied,
-- and the operator renames them and runs it again (docs/settings.md). The tables are locked first
-- (adding the constraints locks them anyway), so no name can change between the check and the
-- constraints. The message lists the first 100 rows; the count is of all of them.
do $$
declare
  v_count bigint;
  v_rows text;
begin
  lock table public.workspaces, public.projects, public.profiles in access exclusive mode;
  with bad as (
    select 'workspaces' as t, w.id from public.workspaces w where not private.valid_text(w.name, 1, 80, false)
    union all
    select 'projects', p.id from public.projects p where not private.valid_text(p.name, 1, 120, false)
    union all
    select 'profiles', f.id from public.profiles f where not private.valid_text(f.display_name, 0, 80, false))
  select count(*), string_agg(b.t || ' ' || b.id, ', ' order by b.t, b.id) filter (where b.n <= 100)
    into v_count, v_rows
    from (select bad.*, row_number() over (order by bad.t, bad.id) as n from bad) b;
  if v_count > 0 then
    raise exception 'stored names break the text rule (ADR 0033 decision 9), nothing applied: % row(s)%: %', v_count,
      case when v_count > 100 then ', the first 100' else '' end, v_rows
      using hint = 'Rename each listed row (workspaces.name, projects.name, profiles.display_name), then run the migration again; docs/settings.md, "Names people type".';
  end if;
end;
$$;
alter table public.workspaces add constraint workspaces_name_text check (private.valid_text(name, 1, 80, false));
alter table public.projects add constraint projects_name_text check (private.valid_text(name, 1, 120, false));
alter table public.profiles add constraint profiles_display_name_text
  check (private.valid_text(display_name, 0, 80, false));

-- Policies (all permissive, to authenticated) ----------------------------------------------------

create policy files_select_member on public.files
  for select to authenticated
  using (workspace_id in (select private.member_workspace_ids()));
-- The uploader while still a member, or an owner of the workspace (M3.md T10), and only once the
-- registered object is gone. Membership is checked here, not left to the select policy, which a
-- DELETE without WHERE or RETURNING doesn't apply. Storage removes an object only while its row makes it readable, so the object is
-- removed first (through the Storage API with the user's session) and the row after; this rule
-- makes that order the only one, so no delete can leave an object nobody can remove (ADR 0033).
-- A member can read every registered object of their workspace, so `not in` sees it.
create policy files_delete_uploader_or_owner on public.files
  for delete to authenticated
  using (
    ((uploaded_by = (select auth.uid()) and workspace_id in (select private.member_workspace_ids()))
     or workspace_id in (select private.owner_workspace_ids()))
    and object_id not in (select o.id from storage.objects o where o.bucket_id = 'deliverables'));

create policy approvals_select_member on public.approvals
  for select to authenticated
  using (file_id in (select f.id from public.files f));

-- storage.objects (ADR 0035). uploads: insert only, into the caller's live slots; no select,
-- update or delete, so a client can't read, replace or remove an upload (the server works there
-- with the secret key). deliverables: select and delete only; no insert or update, so no client
-- writes, copies, moves or upserts there. No policy for anon.
create policy uploads_insert_live_slot on storage.objects
  for insert to authenticated
  with check (bucket_id = 'uploads' and name in (select private.open_upload_paths()));
create policy deliverables_select_registered on storage.objects
  for select to authenticated
  using (bucket_id = 'deliverables' and id in (select private.readable_object_ids()));
create policy deliverables_delete_allowed on storage.objects
  for delete to authenticated
  using (bucket_id = 'deliverables' and id in (select private.deletable_object_ids()));

-- Functions the app calls (RPC) ------------------------------------------------------------------
-- security definer, empty search_path, execute for authenticated only. Errors as in M2: P0001
-- with a stable message key; 42501 not_allowed for anyone not entitled.

-- A member asks to upload a file of p_size_bytes to an active project. Checks the file size limit,
-- a cap of 30 slots per user per hour (counting closed ones), a cap of 30 never-registered slots
-- per user per 24 hours, that the workspace's files plus its open slots plus this one fit its
-- quota, and that the caller's open slots plus this one hold at most half of it. Returns the slot (= future file) id and the path the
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
  v_limit bigint;
  v_quota bigint;
  v_used bigint;
  v_id uuid := gen_random_uuid();
  v_path text;
  v_membership uuid;
begin
  -- Refuse outsiders before any other check or lock, so they learn nothing about the project and
  -- take no lock on another workspace's row. The status is checked once, under the lock below.
  select p.workspace_id into v_ws from public.projects p where p.id = p_project_id;
  if v_uid is null or v_ws is null or not exists (
       select 1 from public.workspace_members m where m.workspace_id = v_ws and m.user_id = v_uid) then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  if current_setting('transaction_isolation') <> 'read committed' then
    raise exception 'start_upload needs read committed, not %', current_setting('transaction_isolation');
  end if;
  if not private.valid_text(p_file_name, 1, 200, false) then
    raise exception 'invalid_file_name' using errcode = 'P0001';
  end if;
  -- One size limit for both buckets: the uploads limit is what Storage enforces on the client, the
  -- deliverables limit what the server's copy meets, and the orphan bound (ADR 0033) rests on it.
  -- upload_buckets stops on any setting the rules rest on (bucket_misconfigured).
  select u.size_limit into v_limit from private.upload_buckets() u;
  if p_size_bytes is null or p_size_bytes < 0 or p_size_bytes > v_limit then
    raise exception 'file_too_large' using errcode = 'P0001';
  end if;

  select w.storage_quota_bytes into v_quota from public.workspaces w where w.id = v_ws for no key update;
  perform pg_advisory_xact_lock(hashtextextended('porchlet.upload_slots:' || v_uid::text, 0));
  -- The membership check above was a plain read, so a removal since then would not stop the write.
  -- Read the membership and the project's status with a share lock: a removal or archive in
  -- progress makes this wait, and one that committed is seen.
  select m.membership_id into v_membership from public.workspace_members m
   where m.workspace_id = v_ws and m.user_id = v_uid for share;
  if v_membership is null then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  -- A project deleted since the first read has no status and is refused the same way.
  if (select p.status from public.projects p where p.id = p_project_id for share) is distinct from 'active' then
    raise exception 'project_archived' using errcode = 'P0001';
  end if;

  -- The caller's and this workspace's slots older than 24 hours (expired, and past both caps).
  -- Expired slots are kept that long so the daily cap below can count them. The rows can belong to
  -- other workspaces (the caller's) and other users (this workspace's), which no lock held here
  -- covers, so two calls could meet on the same rows: rows another transaction has locked are
  -- skipped (it is deleting them, or registering a long-expired slot, which fails), so this never
  -- waits and can't deadlock. A skipped row is deleted by a later call.
  delete from private.upload_slots s
   where s.id in (select o.id from private.upload_slots o
                   where (o.user_id = v_uid or o.workspace_id = v_ws) and o.created_at <= now() - interval '24 hours'
                     for update skip locked);
  if (select count(*) from private.upload_slots s
       where s.user_id = v_uid and s.created_at > now() - interval '1 hour') >= 30 then
    raise exception 'hourly_upload_limit' using errcode = 'P0001';
  end if;
  -- Uploads never registered (open or expired) can't be read or removed by anyone with a login
  -- until M5's cleanup, so each user may leave at most 30 in 24 hours (300 MiB at the size limit).
  if (select count(*) from private.upload_slots s
       where s.user_id = v_uid and s.registered_at is null and s.created_at > now() - interval '24 hours') >= 30 then
    raise exception 'unregistered_upload_limit' using errcode = 'P0001';
  end if;

  v_used := (select coalesce(sum(f.size_bytes), 0) from public.files f where f.workspace_id = v_ws)
          + (select coalesce(sum(s.declared_bytes), 0) from private.upload_slots s
              where s.workspace_id = v_ws and private.upload_slot_live(s));
  if v_used + p_size_bytes > v_quota then
    raise exception 'quota_exceeded' using errcode = 'P0001';
  end if;
  -- One member's open reservations may hold at most half the quota, so a member can't keep the
  -- others (the owner included) from uploading for the 2 hours their slots stay open. At least one
  -- file of the size limit is always allowed, so a small quota doesn't stop a sole member.
  if (select coalesce(sum(s.declared_bytes), 0) from private.upload_slots s
       where s.workspace_id = v_ws and s.user_id = v_uid and private.upload_slot_live(s))
     + p_size_bytes > greatest(v_quota / 2, v_limit) then
    raise exception 'member_reservation_limit' using errcode = 'P0001';
  end if;

  v_path := v_ws::text || '/' || p_project_id::text || '/' || v_id::text;
  insert into private.upload_slots (id, workspace_id, project_id, user_id, object_path, file_name, declared_bytes,
                                    membership_id)
  values (v_id, v_ws, p_project_id, v_uid, v_path, p_file_name, p_size_bytes, v_membership);

  file_id := v_id;
  object_path := v_path;
  return next;
end;
$$;

-- Porchlet's server asks this with the user's session before it copies an upload into
-- deliverables with the secret key (ADR 0035 decision 3), so the key never copies a path that isn't
-- the caller's: the path must be one of the caller's live slots in an active project, and the
-- caller's own upload must be there. Returns the slot's declared size, so the server can refuse a
-- larger upload without copying it. A plain read with no locks: register_file checks all of this
-- again under its locks, so this only keeps the server from copying what it shouldn't.
create function public.check_upload(p_object_path text) returns bigint
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_slot private.upload_slots;
begin
  select s.* into v_slot from private.upload_slots s
   where s.object_path = p_object_path and s.user_id = v_uid;
  if v_uid is null or v_slot.id is null or not private.upload_slot_live(v_slot) then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  if (select p.status from public.projects p where p.id = v_slot.project_id) is distinct from 'active' then
    raise exception 'project_archived' using errcode = 'P0001';
  end if;
  if not exists (select 1 from storage.objects o
                  where o.bucket_id = 'uploads' and o.name = p_object_path and o.owner_id = v_uid::text) then
    raise exception 'upload_missing' using errcode = 'P0001';
  end if;
  return v_slot.declared_bytes;
end;
$$;

-- Registers an upload, called with the uploader's session once Porchlet's server has copied it
-- (ADR 0035): the client stored it in the uploads bucket; the server counted its bytes and wrote
-- them to the same path in deliverables with the secret key; this records that copy. The caller
-- must own the upload; the copy must be the server's (no owner: clients can't write deliverables).
-- The size and object id come from the copy, the kind from the caller's role, the name from the
-- slot. The size may not exceed the size declared to start_upload, so a slot's reservation holds.
-- Locks are taken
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
  v_slot private.upload_slots;
  v_role text;
  v_ws uuid;
  v_size bigint;
  v_object uuid;
  v_type text;
  v_types text[];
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
  select s.* into v_slot
    from private.upload_slots s
   where s.object_path = p_object_path and s.user_id = v_uid
     for update;
  if v_slot.id is null then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  -- Membership and the project's status are read with a share lock (after the workspace and slot
  -- locks, so the lock order holds), so a removal or archive in progress makes this wait. Whether
  -- the slot is still live, made under this membership, upload_slot_live decides below.
  select m.role into v_role from public.workspace_members m
   where m.workspace_id = v_slot.workspace_id and m.user_id = v_uid
     for share;
  if v_role is null then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  if v_slot.registered_at is not null then
    raise exception 'upload_already_registered' using errcode = 'P0001';
  end if;
  if v_slot.expires_at <= now() then
    raise exception 'upload_expired' using errcode = 'P0001';
  end if;
  -- A project deleted after the slot was made has no status and is refused the same way.
  if (select p.status from public.projects p where p.id = v_slot.project_id for share) is distinct from 'active' then
    raise exception 'project_archived' using errcode = 'P0001';
  end if;
  -- The checks above give the specific errors; this is the one definition, and it decides.
  if not private.upload_slot_live(v_slot) then
    raise exception 'not_allowed' using errcode = '42501';
  end if;

  perform 1 from storage.objects o
   where o.bucket_id = 'uploads' and o.name = p_object_path and o.owner_id = v_uid::text
     for share;
  if not found then
    raise exception 'upload_missing' using errcode = 'P0001';
  end if;
  select (o.metadata ->> 'size')::bigint, o.id, o.metadata ->> 'mimetype' into v_size, v_object, v_type
    from storage.objects o
   where o.bucket_id = 'deliverables' and o.name = p_object_path and o.owner_id is null
     for share;
  if v_size is null then
    raise exception 'upload_missing' using errcode = 'P0001';
  end if;
  if v_size > v_slot.declared_bytes then
    raise exception 'upload_larger_than_declared' using errcode = 'P0001';
  end if;
  -- Registering makes an object readable, so it checks the bucket's type list itself rather than
  -- trust that the write applied it (not every Storage write path does, measured, ADR 0034). The
  -- type must be exactly one on the list, with no parameters and in the same case. A missing or
  -- empty list (Storage reads either as "any type") stops it in upload_buckets, as does a public
  -- bucket or a size limit the two buckets don't share.
  select u.types into v_types from private.upload_buckets() u;
  -- array_position, not "= any": a null on the list would make "= any" null, and the check pass.
  if v_type is null or array_position(v_types, v_type) is null then
    raise exception 'file_type_not_allowed' using errcode = 'P0001';
  end if;

  -- Registered files, every other live slot's reservation (the caller's other slots too, the same
  -- set start_upload counts) and this file's stored size must fit, so a reservation start_upload
  -- accepted still holds.
  if (select coalesce(sum(f.size_bytes), 0) from public.files f where f.workspace_id = v_slot.workspace_id)
     + (select coalesce(sum(s.declared_bytes), 0) from private.upload_slots s
         where s.workspace_id = v_slot.workspace_id and s.id <> v_slot.id and private.upload_slot_live(s))
     + v_size > v_quota then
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
-- per client per file, replaced on each call. The comment is normalized by clean_text (blank ends
-- trimmed, line ends made LF) and checked by valid_text (ADR 0033 decision 9): lines of the same
-- characters as names. The approvals UI (PR 3) still shows it in its own bidi-isolated element.
create function public.set_approval(p_file_id uuid, p_decision text, p_comment text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_kind text;
  v_ws uuid;
  v_project uuid;
  v_comment text := nullif(private.clean_text(p_comment), '');
begin
  -- Every row this reads is read with a share lock (the file, then the caller's membership, then
  -- the project), so a delete, removal or archive in progress makes this wait, and one that
  -- committed is seen: a deleted file gives not_allowed, not a foreign key error.
  select f.kind, f.workspace_id, f.project_id into v_kind, v_ws, v_project from public.files f
   where f.id = p_file_id
     for share;
  if v_uid is null or v_kind is null or not exists (
       select 1 from public.workspace_members m
        where m.workspace_id = v_ws and m.user_id = v_uid and m.role = 'client' for share) then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  if v_kind <> 'deliverable' then
    raise exception 'not_a_deliverable' using errcode = 'P0001';
  end if;
  if (select p.status from public.projects p where p.id = v_project for share) is distinct from 'active' then
    raise exception 'project_archived' using errcode = 'P0001';
  end if;
  if p_decision is null or p_decision not in ('approved', 'changes_requested') then
    raise exception 'invalid_decision' using errcode = 'P0001';
  end if;
  if char_length(v_comment) > 2000 then
    raise exception 'comment_too_long' using errcode = 'P0001';
  end if;
  if v_comment is not null and not private.valid_text(v_comment, 1, 2000, true) then
    raise exception 'invalid_comment' using errcode = 'P0001';
  end if;
  insert into public.approvals (file_id, user_id, decision, comment)
  values (p_file_id, v_uid, p_decision, v_comment)
  on conflict (file_id, user_id) do update
    set decision = excluded.decision, comment = excluded.comment, updated_at = now();
end;
$$;

revoke all on function public.start_upload(uuid, text, bigint), public.check_upload(text), public.register_file(text),
  public.set_approval(uuid, text, text) from public, anon, authenticated;
grant execute on function public.start_upload(uuid, text, bigint), public.check_upload(text), public.register_file(text),
  public.set_approval(uuid, text, text) to authenticated;
