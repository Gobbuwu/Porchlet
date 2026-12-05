# shellcheck shell=bash
# Issue #63, ADR 0036 decisions 5 and 6: set_approval's race matrix row and its race with
# start_delete. Sourced by scripts/ci/db-race-check.sh once moved to supabase/tests/race/ (locked:
# merged before the code, ADR 0048). The fixture adds the invitee as a client of the race workspace
# and a stored deliverable in its project; session 2 decides on it as that client.
approval_file=00000000-0000-4000-f000-0000000000aa
rpc='public.set_approval(uuid,text,text)'
matrix_fixture_extra[$rpc]="insert into public.workspace_members (workspace_id, user_id, role) values ('$ws', '$invitee', 'client');
  insert into public.files (id, workspace_id, project_id, kind, name, content_type, size_bytes, state, uploaded_by)
    values ('$approval_file', '$ws', '$proj', 'deliverable', 'race.pdf', 'application/pdf', 1, 'stored', '$owner');"

rpc='public.set_approval(uuid,text,text)'
caller[$rpc]=$invitee
call[$rpc]="select 'done' from public.set_approval('$approval_file', 'approved', null);"
expect[$rpc,member-removal]=not_allowed
expect[$rpc,archive]=project_archived
expect[$rpc,row-delete]="n/a: the API roles can't delete a file row (no delete grant); a delete starts with start_delete, raced in set_approval_vs_start_delete"
holds[$rpc,row-delete]="select not has_table_privilege('anon', 'public.files', 'delete')
                          and not has_table_privilege('authenticated', 'public.files', 'delete')"

# start_delete (owner, session 1) holds the file row for 2 s; set_approval (client, session 2) must
# wait on it, then refuse with file_not_stored, and no approval row may exist.
set_approval_vs_start_delete() {
  current_rpc='public.set_approval(uuid,text,text)'
  matrix_fixture
  local waited rows
  waited=$(race "$owner" "select 'started' from public.start_delete('$approval_file');" \
    "$invitee" "select 'done' from public.set_approval('$approval_file', 'approved', null);" "$work/a1" "$work/a2")
  rows=$(sql "select count(*) from public.approvals where file_id = '$approval_file'")
  check "set_approval during start_delete: it waits, then refuses with file_not_stored" \
    "$([ "$waited" = waited ] && grep -q started "$work/a1" && grep -q file_not_stored "$work/a2" \
         && ! grep -qx done "$work/a2" && [ "$rows" = 0 ] && echo true)" \
    "$waited rows=$rows; session 1: $(tr '\n' ' ' <"$work/a1"); session 2: $(tr '\n' ' ' <"$work/a2")"
}
extra_checks+=(set_approval_vs_start_delete)
