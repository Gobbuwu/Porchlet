# shellcheck shell=bash
# Issue #115, ADR 0052, spec #104 T3: delete_account in the race matrix, and two-session checks of
# it against a membership change: the owner removing the member, and the member's own invitation
# being accepted. Sourced by scripts/ci/db-race-check.sh once moved to supabase/tests/race/ (locked:
# merged before the code, ADR 0049). delete_account deletes the caller's auth.users row under the
# locks of the workspaces they belong to; memberships go by the cascade. For these cases $invitee
# is a client of $ws (matrix_fixture_extra) who uploaded a file and decided on a deliverable.
del_deliverable=00000000-0000-4000-f000-0000000000c1
del_upload=00000000-0000-4000-f000-0000000000c2
# The password check that delete_account uses up (ADR 0072).
del_checked="insert into private.identity_checks (user_id, session_id) values ('$invitee', gen_random_uuid());"

rpc='public.delete_account()'
matrix_fixture_extra[$rpc]="insert into public.workspace_members (workspace_id, user_id, role) values ('$ws', '$invitee', 'client');
  insert into public.files (id, workspace_id, project_id, kind, name, content_type, size_bytes, state, uploaded_by)
    values ('$del_deliverable', '$ws', '$proj', 'deliverable', 'd.pdf', 'application/pdf', 1, 'stored', '$owner'),
           ('$del_upload', '$ws', '$proj', 'upload', 'former.txt', 'text/plain', 1, 'stored', '$invitee');
  insert into public.approvals (file_id, client_id, decision) values ('$del_deliverable', '$invitee', 'approved');
  $del_checked"
caller[$rpc]=$invitee
call[$rpc]="select 'done' from public.delete_account();"
expect[$rpc,member-removal]="n/a: a removal doesn't stop the deletion: the call deletes the caller's own account whatever memberships it finds, and the cascade removes the membership row; both orders are raced in delete_account_vs_member_removal and member_removal_vs_delete_account"
expect[$rpc,archive]="n/a: archiving a project changes nothing delete_account checks: it reads no project, and the files and decisions stay"
expect[$rpc,row-delete]="n/a: the API roles can't delete a workspace (no delete grant); the caller's own account row is what the call deletes"
holds[$rpc,row-delete]="select not has_table_privilege('anon', 'public.workspaces', 'delete')
                          and not has_table_privilege('authenticated', 'public.workspaces', 'delete')"

# The member deleting their account (session 1) holds its locks for 2 s; the owner removing that
# member's membership (session 2) waits on the row the cascade deleted, then finds nothing to
# remove. The account, profile and membership are gone, and the member's upload and decision stay
# with a null uploader and a null client.
delete_account_vs_member_removal() {
  current_rpc='public.delete_account()'
  matrix_fixture
  local waited gone rows kept decided
  waited=$(race "$invitee" "select 'deleted' from public.delete_account();" \
    "$owner" "with d as (delete from public.workspace_members where workspace_id = '$ws' and user_id = '$invitee' returning 1) select 'removed=' || count(*) from d;" \
    "$work/da1" "$work/da2")
  gone=$(sql "select count(*) from auth.users where id = '$invitee'")
  rows=$(sql "select count(*) from public.workspace_members where user_id = '$invitee'")
  kept=$(sql "select count(*) from public.files where id = '$del_upload' and uploaded_by is null")
  decided=$(sql "select count(*) from public.approvals where file_id = '$del_deliverable' and client_id is null and decision = 'approved'")
  check "removing a member while they delete their account waits, then removes nothing; the account is gone and the upload and decision stay" \
    "$([ "$waited" = waited ] && grep -qx deleted "$work/da1" && grep -qx 'removed=0' "$work/da2" \
         && ! grep -q ERROR "$work/da1" "$work/da2" && [ "$gone" = 0 ] && [ "$rows" = 0 ] && [ "$kept" = 1 ] && [ "$decided" = 1 ] && echo true)" \
    "$waited gone=$gone memberships=$rows upload-kept=$kept decision-kept=$decided; session 1: $(tr '\n' ' ' <"$work/da1"); session 2: $(tr '\n' ' ' <"$work/da2")"
}

# The owner removing the member (session 1) holds the membership row for 2 s; the member deleting
# their account (session 2) waits on it, then deletes. No error, no membership left.
member_removal_vs_delete_account() {
  current_rpc='public.delete_account()'
  matrix_fixture
  local waited gone rows
  waited=$(race "$owner" "with d as (delete from public.workspace_members where workspace_id = '$ws' and user_id = '$invitee' returning 1) select 'removed=' || count(*) from d;" \
    "$invitee" "select 'deleted' from public.delete_account();" "$work/dm1" "$work/dm2")
  gone=$(sql "select count(*) from auth.users where id = '$invitee'")
  rows=$(sql "select count(*) from public.workspace_members where user_id = '$invitee'")
  check "deleting an account while the member is being removed waits, then deletes; no error and no membership is left" \
    "$([ "$waited" = waited ] && grep -qx 'removed=1' "$work/dm1" && grep -qx deleted "$work/dm2" \
         && ! grep -q ERROR "$work/dm1" "$work/dm2" && [ "$gone" = 0 ] && [ "$rows" = 0 ] && echo true)" \
    "$waited gone=$gone memberships=$rows; session 1: $(tr '\n' ' ' <"$work/dm1"); session 2: $(tr '\n' ' ' <"$work/dm2")"
}

# A person deleting their account (session 1) while their pending invitation is accepted from
# another session of the same account (session 2): the accept waits on the account, then refuses
# cleanly. It must not run into the foreign key (a 23503 would reach the page as a general error),
# join nobody, or leave the invitation marked accepted.
delete_account_vs_accept() {
  current_rpc=none
  matrix_fixture
  sql "$del_checked" >/dev/null
  local waited gone rows open
  waited=$(race "$invitee" "select 'deleted' from public.delete_account();" \
    "$invitee" "select 'accepted' from public.accept_invitation('$mtok');" "$work/dc1" "$work/dc2")
  gone=$(sql "select count(*) from auth.users where id = '$invitee'")
  rows=$(sql "select count(*) from public.workspace_members where user_id = '$invitee'")
  open=$(sql "select count(*) from public.invitations where id = '$inv' and accepted_at is null")
  check "accepting an invitation while the account is being deleted waits, then refuses without a foreign key error; nobody joins" \
    "$([ "$waited" = waited ] && grep -qx deleted "$work/dc1" && ! grep -qx accepted "$work/dc2" \
         && ! grep -qi 'foreign key' "$work/dc2" && grep -q ERROR "$work/dc2" && [ "$gone" = 0 ] && [ "$rows" = 0 ] && [ "$open" = 1 ] && echo true)" \
    "$waited gone=$gone memberships=$rows open-invitation=$open; session 1: $(tr '\n' ' ' <"$work/dc1"); session 2: $(tr '\n' ' ' <"$work/dc2")"
}
extra_checks+=(delete_account_vs_member_removal member_removal_vs_delete_account delete_account_vs_accept)
