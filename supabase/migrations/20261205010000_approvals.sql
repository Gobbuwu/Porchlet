-- M3 issue #63, spec #48 D6 and ADR 0036 decision 5: approvals on deliverables. One row per
-- client per file holds that client's current decision; the table is written only by
-- set_approval, and members of the workspace read it. Checked by
-- supabase/tests/database/150_approvals.test.sql and scripts/ci/db-race-check.sh with
-- supabase/tests/race/063_set_approval.sh (the matrix row, and set_approval against start_delete).

-- The table ---------------------------------------------------------------------------------------
-- file_id cascades: deleting a file deletes its decisions (no history is kept; ADR 0036 decision 5),
-- which also keeps finish_delete from sticking on a row it can't delete. client_id cascades too, so
-- no decision outlives its account. The comment goes through the text rule (ADR 0039, multi-line,
-- 1 to 2000 characters; no comment is null, never an empty string).
create table public.approvals (
  file_id uuid not null references public.files (id) on delete cascade,
  client_id uuid not null references auth.users (id) on delete cascade,
  decision text not null check (decision in ('approved', 'changes_requested')),
  comment text constraint approvals_comment_text check (comment is null or private.valid_text(comment, 1, 2000, true)),
  updated_at timestamptz not null default now(),
  primary key (file_id, client_id)
);
create index approvals_client_id_idx on public.approvals (client_id); -- the cascade from an account

-- Members of a file's workspace read its decisions. No write grants: the rows are written only by
-- set_approval (ADR 0006). The files select policy already limits the subquery to the caller's
-- workspaces, so this one reads the same way (set-based, as every M2 policy).
alter table public.approvals enable row level security;
grant select on public.approvals to authenticated;
create policy approvals_select_member on public.approvals
  for select to authenticated
  using (file_id in (select f.id from public.files f where f.workspace_id in (select private.member_workspace_ids())));

-- set_approval -------------------------------------------------------------------------------------
-- A client of the file's workspace records, or changes, their decision on a stored deliverable of an
-- active project. Under the account, workspace and membership locks of member_role_locked (ADR
-- 0044); then the project row `for share` (an archive in flight finishes first, and this refuses),
-- then the file row `for share`, so a start_delete in flight finishes first and this refuses with
-- file_not_stored (race matrix; decision 6). The same lock order as add_file; no call waits for
-- another that waits for it. Owners, outsiders, other workspaces' members, removed members and a
-- file that doesn't exist all get not_allowed. Refusals write nothing.
create function public.set_approval(p_file_id uuid, p_decision text, p_comment text) returns void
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
revoke all on function public.set_approval(uuid, text, text) from public, anon, authenticated;
grant execute on function public.set_approval(uuid, text, text) to authenticated;
