# shellcheck shell=bash
# Issue #62, ADR 0036 decision 5: start_delete and finish_delete in the race matrix, and two
# two-session checks of start_delete. Sourced by scripts/ci/db-race-check.sh once moved to
# supabase/tests/race/ (locked: merged before the code, ADR 0049). start_delete authorizes a delete
# once, under the workspace, membership and file row locks; finish_delete only records that the
# object is gone.
mfile=00000000-0000-4000-f000-0000000000bb
rpc='public.start_delete(uuid)'
caller[$rpc]=$owner2
matrix_fixture_extra[$rpc]="insert into public.files (id, workspace_id, project_id, kind, name, content_type, size_bytes, state, uploaded_by)
                       values ('$mfile', '$ws', '$proj', 'deliverable', 'race.txt', 'text/plain', 1, 'stored', '$owner2');"
call[$rpc]="select 'done' from public.start_delete('$mfile');"
expect[$rpc,member-removal]=not_allowed
expect[$rpc,archive]="n/a: archiving a project doesn't stop deletes (ADR 0036 decision 5); start_delete reads no project status"
expect[$rpc,row-delete]="n/a: the API roles can't delete a file row (no delete grant; start_delete against itself is delete_start_vs_start)"
holds[$rpc,row-delete]="select not has_table_privilege('anon', 'public.files', 'delete')
                          and not has_table_privilege('authenticated', 'public.files', 'delete')"

rpc='public.finish_delete(uuid)'
caller[$rpc]=$owner2
expect[$rpc,member-removal]="n/a: the delete was authorized once, at start_delete; finish_delete records only that the object is gone; its one owner read (is_owner, for the AAL2 check of ADR 0050) can only refuse, never allow (ADR 0036 decision 5; 140_file_deletes, 170_aal)"
holds[$rpc,member-removal]="select position('workspace_members' in p.prosrc) = 0 and position('member_role' in p.prosrc) = 0
                              from pg_proc p where p.oid = 'public.finish_delete(uuid)'::regprocedure"
expect[$rpc,archive]="n/a: as for member removal; archiving doesn't stop deletes"
expect[$rpc,row-delete]="n/a: the API roles can't delete a file row (no delete grant)"
holds[$rpc,row-delete]="select not has_table_privilege('anon', 'public.files', 'delete')
                          and not has_table_privilege('authenticated', 'public.files', 'delete')"

# Two start_delete calls at once on one stored file, by its two owners: the second waits on the
# row lock, then takes the deleting row as a retry; the row is deleting once.
delete_start_vs_start() {
  current_rpc=none
  matrix_fixture
  local waited started state
  sql "insert into public.files (id, workspace_id, project_id, kind, name, content_type, size_bytes, state, uploaded_by)
         values ('$mfile', '$ws', '$proj', 'deliverable', 'd.txt', 'text/plain', 1, 'stored', '$owner');" >/dev/null
  waited=$(race "$owner" "select 'started' from public.start_delete('$mfile');" \
    "$owner2" "select 'started' from public.start_delete('$mfile');" "$work/d1" "$work/d2")
  started=$(count '^started$' "$work/d1" "$work/d2")
  state=$(sql "select state from public.files where id = '$mfile'")
  check "parallel start_delete: the second waits, both are accepted (the second as a retry), the row is deleting" \
    "$([ "$waited" = waited ] && [ "$started" = 2 ] && [ "$state" = deleting ] && echo true)" \
    "$waited started=$started state=$state; session 1: $(tr '\n' ' ' <"$work/d1"); session 2: $(tr '\n' ' ' <"$work/d2")"
}

# start_delete on a storing row whose lease has passed, against finish_upload for it with the
# object in place: the delete holds the row lock; finish_upload waits, then finds it deleting.
delete_start_vs_finish_upload() {
  current_rpc=none
  matrix_fixture
  local waited state
  sql "insert into public.files (id, workspace_id, project_id, kind, name, content_type, size_bytes, state, uploaded_by, created_at)
         values ('$mfile', '$ws', '$proj', 'deliverable', 'late.txt', 'text/plain', 1, 'storing', '$owner2', now() - interval '16 minutes');
       insert into storage.objects (bucket_id, name, metadata)
         values ('deliverables', '$ws/$proj/$mfile', '{\"size\": 1}');" >/dev/null
  waited=$(race "$owner" "select 'started' from public.start_delete('$mfile');" \
    "$owner2" "select 'finished' from public.finish_upload('$mfile');" "$work/l1" "$work/l2")
  state=$(sql "select state from public.files where id = '$mfile'")
  sql "set storage.allow_delete_query = 'true'; delete from storage.objects where bucket_id = 'deliverables' and name = '$ws/$proj/$mfile';" >/dev/null
  check "start_delete past the lease against finish_upload: finish_upload waits, then refuses with upload_not_storing" \
    "$([ "$waited" = waited ] && grep -qx started "$work/l1" && grep -q upload_not_storing "$work/l2" && [ "$state" = deleting ] && echo true)" \
    "$waited state=$state; session 1: $(tr '\n' ' ' <"$work/l1"); session 2: $(tr '\n' ' ' <"$work/l2")"
}
extra_checks+=(delete_start_vs_start delete_start_vs_finish_upload)
