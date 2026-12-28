# shellcheck shell=bash
# Issue #267, spec #260 AC3, threat W4: delete_workspace in the race matrix, and two-session checks
# of it against an upload, an accept, and another owner's delete. Sourced by scripts/ci/db-race-check.sh
# once moved to supabase/tests/race/ (locked: merged before the code, ADR 0049). Locks go account,
# workspace, then the rows under it (ADR 0044): delete_workspace takes the workspace for update at
# once, and accept_invitation takes the workspace before the invitation.
rpc='public.delete_workspace(uuid,text)'
caller[$rpc]=$owner2
call[$rpc]="select 'done' from public.delete_workspace('$ws', 'race');"
expect[$rpc,member-removal]=not_allowed
expect[$rpc,archive]="n/a: it checks no project; an archived one goes with the workspace"
expect[$rpc,row-delete]="n/a: only this function deletes a workspace (no delete grant); two at once are raced in delete_workspace_twice"
holds[$rpc,row-delete]="select not has_table_privilege('anon', 'public.workspaces', 'delete')
                          and not has_table_privilege('authenticated', 'public.workspaces', 'delete')"

workspace_rows() { # what is left of $ws: workspace, members, files, invitations
  sql "select (select count(*) from public.workspaces where id = '$ws') || '/' ||
              (select count(*) from public.workspace_members where workspace_id = '$ws') || '/' ||
              (select count(*) from public.files where workspace_id = '$ws') || '/' ||
              (select count(*) from public.invitations where workspace_id = '$ws')"
}
outputs() { echo "session 1: $(tr '\n' ' ' <"$1"); session 2: $(tr '\n' ' ' <"$2")"; }

# An upload that starts while the workspace is being deleted waits, then is refused.
delete_workspace_vs_add_file() {
  current_rpc=none
  matrix_fixture
  local waited left
  waited=$(race "$owner" "select 'deleted' from public.delete_workspace('$ws', 'race');" \
    "$owner2" "select 'added' from public.add_file('$proj', 'late.txt', 1, 'text/plain');" "$work/wf1" "$work/wf2")
  left=$(workspace_rows)
  check "an upload during a workspace delete waits, then gets not_allowed; no row is left" \
    "$([ "$waited" = waited ] && grep -qx deleted "$work/wf1" && grep -q not_allowed "$work/wf2" && [ "$left" = 0/0/0/0 ] && echo true)" \
    "$waited left=$left; $(outputs "$work/wf1" "$work/wf2")"
}

# An upload that came first makes the delete wait, then refuse: the row, and so its object, is known.
add_file_vs_delete_workspace() {
  current_rpc=none
  matrix_fixture
  local waited left
  waited=$(race "$owner2" "select 'added' from public.add_file('$proj', 'early.txt', 1, 'text/plain');" \
    "$owner" "select 'deleted' from public.delete_workspace('$ws', 'race');" "$work/fw1" "$work/fw2")
  left=$(workspace_rows)
  check "a workspace delete during an upload waits, then gets workspace_has_files; the workspace and the file row stay" \
    "$([ "$waited" = waited ] && grep -qx added "$work/fw1" && grep -q workspace_has_files "$work/fw2" && [ "$left" = 1/2/1/1 ] && echo true)" \
    "$waited left=$left; $(outputs "$work/fw1" "$work/fw2")"
}

delete_workspace_vs_accept() {
  current_rpc=none
  matrix_fixture
  local waited left
  waited=$(race "$owner" "select 'deleted' from public.delete_workspace('$ws', 'race');" \
    "$invitee" "select 'accepted' from public.accept_invitation('$mtok');" "$work/wa1" "$work/wa2")
  left=$(workspace_rows)
  check "an accept during a workspace delete waits, then gets invitation_invalid; nobody joins" \
    "$([ "$waited" = waited ] && grep -qx deleted "$work/wa1" && grep -q invitation_invalid "$work/wa2" && [ "$left" = 0/0/0/0 ] && echo true)" \
    "$waited left=$left; $(outputs "$work/wa1" "$work/wa2")"
}

accept_vs_delete_workspace() {
  current_rpc=none
  matrix_fixture
  local waited left
  waited=$(race "$invitee" "select 'accepted' from public.accept_invitation('$mtok');" \
    "$owner" "select 'deleted' from public.delete_workspace('$ws', 'race');" "$work/aw1" "$work/aw2")
  left=$(workspace_rows)
  check "a workspace delete during an accept waits, then deletes it all, the new membership included" \
    "$([ "$waited" = waited ] && grep -qx accepted "$work/aw1" && grep -qx deleted "$work/aw2" && [ "$left" = 0/0/0/0 ] && echo true)" \
    "$waited left=$left; $(outputs "$work/aw1" "$work/aw2")"
}

# Two owners at once: the second waits and finds nothing. With a share lock upgraded in both, one
# would end in a deadlock error instead.
delete_workspace_twice() {
  current_rpc=none
  matrix_fixture
  local waited left
  waited=$(race "$owner" "select 'deleted' from public.delete_workspace('$ws', 'race');" \
    "$owner2" "select 'deleted' from public.delete_workspace('$ws', 'race');" "$work/ww1" "$work/ww2")
  left=$(workspace_rows)
  check "two owners deleting one workspace: the second waits, then gets not_allowed" \
    "$([ "$waited" = waited ] && grep -qx deleted "$work/ww1" && grep -q not_allowed "$work/ww2" && [ "$left" = 0/0/0/0 ] && echo true)" \
    "$waited left=$left; $(outputs "$work/ww1" "$work/ww2")"
}

# Lock order: while the workspace row is locked, accept_invitation waits without holding the
# invitation, which a cascading delete of the workspace takes after it. Holding it would deadlock.
accept_locks_the_workspace_first() {
  current_rpc=none
  matrix_fixture
  local waited=did-not-wait free
  PGAPPNAME=porchlet-race-s1 psql "$db" -X -q -tA -v ON_ERROR_STOP=1 >"$work/al1" 2>&1 \
    -c "begin; select 1 from public.workspaces where id = '$ws' for update; select pg_sleep(2); commit;" &
  wait_for porchlet-race-s1 "state = 'active' and query like '%pg_sleep(2)%' and wait_event = 'PgSleep'" \
    || { echo "FAIL session 1 never reached its sleep"; exit 1; }
  as_user "$invitee" "select 'accepted' from public.accept_invitation('$mtok');" 0 porchlet-race-s2 >"$work/al2" &
  wait_for porchlet-race-s2 "wait_event_type = 'Lock'" && waited=waited
  free=$(sql "select count(*) from (select 1 from public.invitations where id = '$inv' for update skip locked) i")
  wait
  check "accept_invitation waits for the workspace before it locks the invitation, then joins" \
    "$([ "$waited" = waited ] && [ "$free" = 1 ] && grep -qx accepted "$work/al2" && echo true)" \
    "$waited invitation-free=$free; $(outputs "$work/al1" "$work/al2")"
}
extra_checks+=(delete_workspace_vs_add_file add_file_vs_delete_workspace delete_workspace_vs_accept
  accept_vs_delete_workspace delete_workspace_twice accept_locks_the_workspace_first)
