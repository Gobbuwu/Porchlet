# shellcheck shell=bash
# Issue #114, ADR 0051, spec #104 T3: resend_invitation in the race matrix, and two-session checks
# of it against accept, withdraw and member removal. Sourced by scripts/ci/db-race-check.sh once
# moved to supabase/tests/race/ (locked: merged before the code, ADR 0049). resend_invitation
# takes the caller's membership and the workspace (member_role_locked), then the invitation row,
# and rotates token_hash in that transaction. The fixture's invitation ($inv, token $mtok) is for
# $invitee's address in workspace $ws, whose owners are $owner and $owner2.

rpc='public.resend_invitation(uuid)'
caller[$rpc]=$owner2
call[$rpc]="select 'done' from public.resend_invitation('$inv');"
expect[$rpc,member-removal]=not_allowed
expect[$rpc,archive]=$no_project
# A vanished invitation proves no ownership, so it answers like an outsider's id (as
# clear_unconfirmed_signup does).
target[$rpc]="delete from public.invitations where id = '$inv'"
expect[$rpc,row-delete]=not_allowed

# Accept (session 1, the invitee) holds the invitation row for 2 s; resend (session 2, an owner)
# must wait on it, then refuse with invitation_used. The invitee joined once, and the token the
# accept used is the one still stored (the resend rotated nothing).
resend_vs_accept() {
  current_rpc=none
  matrix_fixture
  local waited members same
  waited=$(race "$invitee" "select 'accepted' from public.accept_invitation('$mtok');" \
    "$owner2" "select 'resent' from public.resend_invitation('$inv');" "$work/ra1" "$work/ra2")
  members=$(sql "select count(*) from public.workspace_members where workspace_id = '$ws' and user_id = '$invitee'")
  same=$(sql "select token_hash = extensions.digest(decode('$mtok', 'hex'), 'sha256') from public.invitations where id = '$inv'")
  check "resend during accept: it waits, then refuses with invitation_used; the invitee joined once and the token is unchanged" \
    "$([ "$waited" = waited ] && grep -qx accepted "$work/ra1" && grep -q invitation_used "$work/ra2" \
         && ! grep -qx resent "$work/ra2" && [ "$members" = 1 ] && [ "$same" = t ] && echo true)" \
    "$waited members=$members same=$same; session 1: $(tr '\n' ' ' <"$work/ra1"); session 2: $(tr '\n' ' ' <"$work/ra2")"
}

# Resend (session 1, an owner) holds the invitation row for 2 s; accept with the OLD token (session
# 2, the invitee) must wait, then re-check and refuse with invitation_invalid. The invitee did not
# join, and the new token then accepts.
accept_vs_resend() {
  current_rpc=none
  matrix_fixture
  local waited members newtok joined
  waited=$(race "$owner2" "select 'token=' || public.resend_invitation('$inv');" \
    "$invitee" "select 'accepted' from public.accept_invitation('$mtok');" "$work/ar1" "$work/ar2")
  members=$(sql "select count(*) from public.workspace_members where workspace_id = '$ws' and user_id = '$invitee'")
  newtok=$(grep -oE 'token=[0-9a-f]{64}' "$work/ar1" | head -n1 | cut -d= -f2 || true)
  joined=none
  if [[ $newtok =~ ^[0-9a-f]{64}$ ]]; then
    joined=$(as_user "$invitee" "select 'joined=' || public.accept_invitation('$newtok');" | grep -c "^joined=$ws\$" || true)
  fi
  check "accept with the old token during a resend: it waits, then refuses with invitation_invalid; the new token accepts" \
    "$([ "$waited" = waited ] && [ -n "$newtok" ] && grep -q invitation_invalid "$work/ar2" \
         && ! grep -qx accepted "$work/ar2" && [ "$members" = 0 ] && [ "$joined" = 1 ] && echo true)" \
    "$waited members=$members joined=$joined; session 1: $(tr '\n' ' ' <"$work/ar1"); session 2: $(tr '\n' ' ' <"$work/ar2")"
}

# Resend (session 1) holds the invitation row; the owner withdrawing it (session 2, a delete of an
# unaccepted invitation) must wait, then delete it. Nothing is left to accept with either token.
withdraw_vs_resend() {
  current_rpc=none
  matrix_fixture
  local waited left
  waited=$(race "$owner2" "select 'token=' || public.resend_invitation('$inv');" \
    "$owner" "with d as (delete from public.invitations where id = '$inv' returning 1) select 'deleted=' || count(*) from d;" \
    "$work/wr1" "$work/wr2")
  left=$(sql "select count(*) from public.invitations where id = '$inv'")
  check "withdrawing an invitation during a resend waits, then deletes it; no row is left" \
    "$([ "$waited" = waited ] && grep -qE '^token=[0-9a-f]{64}$' "$work/wr1" && grep -qx 'deleted=1' "$work/wr2" \
         && ! grep -q ERROR "$work/wr1" "$work/wr2" && [ "$left" = 0 ] && echo true)" \
    "$waited left=$left; session 1: $(tr '\n' ' ' <"$work/wr1"); session 2: $(tr '\n' ' ' <"$work/wr2")"
}

# Resend (session 1, owner 2) holds its membership row share-locked; removing that owner (session 2,
# the first owner) must wait for the call, then remove the member. The resend itself succeeded.
resend_vs_member_removal() {
  current_rpc=none
  matrix_fixture
  local waited members
  waited=$(race "$owner2" "select 'token=' || public.resend_invitation('$inv');" \
    "$owner" "with d as (delete from public.workspace_members where workspace_id = '$ws' and user_id = '$owner2' returning 1) select 'removed=' || count(*) from d;" \
    "$work/rm1" "$work/rm2")
  members=$(sql "select count(*) from public.workspace_members where workspace_id = '$ws' and user_id = '$owner2'")
  check "removing the member who is resending waits for the resend, then removes them" \
    "$([ "$waited" = waited ] && grep -qE '^token=[0-9a-f]{64}$' "$work/rm1" && grep -qx 'removed=1' "$work/rm2" \
         && ! grep -q ERROR "$work/rm1" "$work/rm2" && [ "$members" = 0 ] && echo true)" \
    "$waited members=$members; session 1: $(tr '\n' ' ' <"$work/rm1"); session 2: $(tr '\n' ' ' <"$work/rm2")"
}
extra_checks+=(resend_vs_accept accept_vs_resend withdraw_vs_resend resend_vs_member_removal)
