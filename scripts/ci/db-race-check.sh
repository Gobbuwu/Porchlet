#!/usr/bin/env bash
# Checks what pgTAP can't, because it needs two database sessions at once (M2 threat model T4, T7):
#   1. two parallel accept_invitation calls with one token: exactly one joins, the other gets
#      invitation_used;
#   2. two parallel create_invitation calls by the two owners of one workspace when it has 19
#      pending: exactly one succeeds, the other gets workspace_invitation_limit (different owners,
#      so only the workspace row lock keeps them in order);
#   3. two parallel create_invitation calls by one owner in two workspaces, with 19 invitations
#      made in the last hour: exactly one succeeds, the other gets hourly_invitation_limit;
#   4. create_invitation refuses repeatable read (its counts would come from an old snapshot);
#   5. the invite cleanup waiting on an account's row lock (Supabase Auth updating it for a new
#      invite) keeps the account when that new invitation committed while it waited (ADR 0024
#      section 7: the open-invitation check takes a fresh snapshot);
#   6. an owner withdrawing an invitation while it is being accepted: the delete waits on the
#      accept's row lock, then re-checks the row, so the accepted invitation stays (ADR 0026:
#      owners may delete only invitations not yet accepted);
#   7. the race matrix (ADR 0044): every function the API roles can call that can write, and
#      every trigger function their writes fire, against every change that takes away what it
#      checked (member removal, archive, row delete);
#   8. lock order (ADR 0044): private.member_role_locked locks the caller's account and the
#      workspace before the membership, the order a cascade from either takes, so deleting either
#      waits at its own row instead of deadlocking inside its cascade;
#   9. two parallel add_file calls by the two owners of one workspace when only one file fits in
#      its 200 MB quota: exactly one succeeds, the other gets quota_exceeded (issue #61);
#  10. two parallel add_file calls by one member in two workspaces after 29 uploads this hour:
#      exactly one succeeds, the other gets upload_rate_limited (the per-account lock);
#  11. add_file refuses repeatable read (its quota and hourly counts would come from an old snapshot);
#  12. two parallel start_delete calls on one stored file: the second waits on the row lock, then
#      takes the deleting row as a retry; the row is deleting once (issue #62);
#  13. start_delete on a storing row past its lease against finish_upload for it: finish_upload
#      waits on the row lock, then refuses with upload_not_storing; the row stays deleting.
# Session 1 holds its transaction open for 2 seconds after its call. Session 2 starts only once
# session 1 is in that sleep (seen in pg_stat_activity), so session 1 already holds its locks, and
# each check also requires that session 2 was seen waiting on a lock: a slow runner can't turn the
# race into two calls in a row that pass without the locks. Run after `npx supabase db start`. It writes throwaway
# rows with fixed ids and deletes them on exit.
set -euo pipefail

db=${DB_URL:-postgresql://postgres:postgres@127.0.0.1:24322/postgres}
work=$(mktemp -d)
fail=0
check() { if [ "$2" = "true" ]; then echo "ok   $1"; else echo "FAIL $1 ($3)"; fail=1; fi; }
sql() { psql "$db" -X -tA -v ON_ERROR_STOP=1 -c "$1"; }
count() { cat "${@:2}" | grep -cE -- "$1" || true; } # matching lines across files; 0 is not an error

owner=00000000-0000-4000-a000-0000000000aa
owner2=00000000-0000-4000-a000-0000000000ab
invitee=00000000-0000-4000-a000-0000000000cc
reinvited=00000000-0000-4000-a000-0000000000dd
ws=00000000-0000-4000-c000-0000000000aa
ws2=00000000-0000-4000-c000-0000000000ab
as_user() { # $1 user id, $2 SQL, $3 seconds to hold the transaction, $4 application_name
  PGAPPNAME=${4:-porchlet-race} psql "$db" -X -q -tA -v ON_ERROR_STOP=1 2>&1 <<SQL || true
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"$1","role":"authenticated"}', true);
$2
select pg_sleep(${3:-0});
commit;
SQL
}

# Polls pg_stat_activity (up to 10 s) until a session with application_name $1 matches $2.
wait_for() {
  local i
  for i in $(seq 1 100); do
    [ "$(sql "select count(*) from pg_stat_activity where application_name = '$1' and $2")" -gt 0 ] && return 0
    sleep 0.1
  done
  return 1
}
# Starts session 1 (holds 2 s) and session 2, in the background, writing to $5 and $6. Prints
# "waited" when session 2 was seen waiting on a lock while session 1 held its transaction.
race() { # $1 user, $2 SQL for session 1, $3 user, $4 SQL for session 2, $5 $6 output files
  as_user "$1" "$2" 2 porchlet-race-s1 >"$5" &
  # race runs inside $(...), so a failure goes to stderr (stdout is captured) and stops session 1;
  # the non-zero status then ends the script through set -e.
  wait_for porchlet-race-s1 "state = 'active' and query like '%pg_sleep(2)%'" \
    || { echo "FAIL session 1 never reached its sleep" >&2; kill %1 2>/dev/null; wait; exit 1; }
  as_user "$3" "$4" 0 porchlet-race-s2 >"$6" &
  if wait_for porchlet-race-s2 "wait_event_type = 'Lock'"; then echo waited; else echo "did-not-wait"; fi
  wait
}

delete_rows() {
  sql "set storage.allow_delete_query = 'true';
       delete from storage.objects where bucket_id = 'deliverables' and (name like '$ws/%' or name like '$ws2/%');
       delete from public.files where workspace_id in ('$ws', '$ws2');
       delete from public.workspaces where id in ('$ws', '$ws2');
       delete from private.invitation_sends where user_id in ('$owner', '$owner2');
       delete from private.file_uploads where user_id in ('$owner', '$owner2');
       delete from auth.users where id in ('$owner', '$owner2', '$invitee', '$reinvited');" >/dev/null
}
trap 'delete_rows || true; rm -rf "$work"' EXIT
delete_rows

sql "insert into auth.users (id, email, email_confirmed_at) values
       ('$owner', 'race-owner@example.test', now()), ('$owner2', 'race-owner2@example.test', now()),
       ('$invitee', 'race-invitee@example.test', now());
     insert into public.workspaces (id, name, created_by) values ('$ws', 'race', '$owner'), ('$ws2', 'race 2', '$owner');
     insert into public.workspace_members (workspace_id, user_id, role)
       values ('$ws', '$owner', 'owner'), ('$ws', '$owner2', 'owner'), ('$ws2', '$owner', 'owner');" >/dev/null

# 1. Two accepts of one token at once.
token=$(as_user "$owner" "select token from public.create_invitation('$ws', 'race-invitee@example.test');" | sed -n 2p)
[[ $token =~ ^[0-9a-f]{64}$ ]] || { echo "FAIL could not create the invitation: $token"; exit 1; }
waited=$(race "$invitee" "select public.accept_invitation('$token');" \
  "$invitee" "select public.accept_invitation('$token');" "$work/a1" "$work/a2")
joined=$(count "^$ws\$" "$work/a1" "$work/a2")
used=$(count 'invitation_used' "$work/a1" "$work/a2")
members=$(sql "select count(*) from public.workspace_members where workspace_id = '$ws' and user_id = '$invitee'")
check "parallel accepts: the second waits, one joins, the other gets invitation_used" \
  "$([ "$waited" = waited ] && [ "$joined" = 1 ] && [ "$used" = 1 ] && [ "$members" = 1 ] && echo true)" \
  "$waited joined=$joined used=$used memberships=$members; session 1: $(tr '\n' ' ' <"$work/a1"); session 2: $(tr '\n' ' ' <"$work/a2")"

# 2. Two creates at once, by the workspace's two owners, when it has 19 pending invitations. Rows
# are inserted directly, so the hourly counts stay low and only the workspace cap can refuse. (The
# app makes one owner per workspace; two are set up here so the per-owner lock can't help.)
sql "insert into public.invitations (workspace_id, email, token_hash, invited_by)
       select '$ws', 'pending' || g || '@example.test', extensions.digest('race' || g, 'sha256'), '$owner'
         from generate_series(1, 18) g;" >/dev/null
pending=$(sql "select count(*) from public.invitations where workspace_id = '$ws' and accepted_at is null")
[ "$pending" = 18 ] || { echo "FAIL expected 18 pending before the race, found $pending"; exit 1; }
as_user "$owner" "select 1 from public.create_invitation('$ws', 'nineteen@example.test');" >/dev/null
waited=$(race "$owner" "select 'created' from public.create_invitation('$ws', 'first@example.test');" \
  "$owner2" "select 'created' from public.create_invitation('$ws', 'second@example.test');" "$work/c1" "$work/c2")
created=$(count '^created$' "$work/c1" "$work/c2")
capped=$(count 'workspace_invitation_limit' "$work/c1" "$work/c2")
pending=$(sql "select count(*) from public.invitations where workspace_id = '$ws' and accepted_at is null")
check "parallel creates at 19 pending: the second waits, one succeeds, the other gets workspace_invitation_limit" \
  "$([ "$waited" = waited ] && [ "$created" = 1 ] && [ "$capped" = 1 ] && [ "$pending" = 20 ] && echo true)" \
  "$waited created=$created capped=$capped pending=$pending; session 1: $(tr '\n' ' ' <"$work/c1"); session 2: $(tr '\n' ' ' <"$work/c2")"

# 3. Two creates at once in two workspaces when the owner has made 19 invitations this hour. The
# workspace row locks differ, so only the per-owner lock keeps the hourly count in order.
sql "delete from public.invitations where workspace_id in ('$ws', '$ws2');
     delete from private.invitation_sends where user_id = '$owner';
     insert into private.invitation_sends (user_id) select '$owner' from generate_series(1, 19);" >/dev/null
waited=$(race "$owner" "select 'created' from public.create_invitation('$ws', 'hourly1@example.test');" \
  "$owner" "select 'created' from public.create_invitation('$ws2', 'hourly2@example.test');" "$work/h1" "$work/h2")
created=$(count '^created$' "$work/h1" "$work/h2")
capped=$(count 'hourly_invitation_limit' "$work/h1" "$work/h2")
sends=$(sql "select count(*) from private.invitation_sends where user_id = '$owner'")
check "parallel creates in two workspaces at 19 this hour: the second waits, one succeeds, the other gets hourly_invitation_limit" \
  "$([ "$waited" = waited ] && [ "$created" = 1 ] && [ "$capped" = 1 ] && [ "$sends" = 20 ] && echo true)" \
  "$waited created=$created capped=$capped sends=$sends; session 1: $(tr '\n' ' ' <"$work/h1"); session 2: $(tr '\n' ' ' <"$work/h2")"

# 4. Repeatable read is refused.
rr=$(psql "$db" -X -tA 2>&1 <<SQL || true
begin isolation level repeatable read;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"$owner","role":"authenticated"}', true);
select * from public.create_invitation('$ws', 'rr@example.test');
rollback;
SQL
)
check "create_invitation refuses repeatable read" \
  "$(grep -q 'create_invitation needs read committed, not repeatable read' <<<"$rr" && echo true)" "$rr"

# 5. The cleanup against a re-invite. Session 1 stands in for Supabase Auth: it holds the account's
# row lock for 2 seconds, as its update for a new invite would. Session 2 runs the cleanup for the
# address (as the after-delete trigger does), which starts while the address has no open
# invitation and waits on that lock. Meanwhile the new invitation commits. When session 1 ends,
# the cleanup re-checks the row and must keep it. The address has no invitation row before the
# race, so the hourly job (which only touches addresses Porchlet invited) can't delete the account
# if it fires during the setup.
sql "delete from public.invitations where workspace_id in ('$ws', '$ws2');
     insert into auth.users (id, email, invited_at) values ('$reinvited', 'race-reinvited@example.test', now());" >/dev/null
PGAPPNAME=porchlet-race-s1 psql "$db" -X -q -tA -v ON_ERROR_STOP=1 >"$work/r1" 2>&1 <<SQL &
begin;
update auth.users set invited_at = now() where id = '$reinvited';
select pg_sleep(2);
commit;
SQL
wait_for porchlet-race-s1 "state = 'active' and query like '%pg_sleep(2)%'" \
  || { echo "FAIL session 1 never reached its sleep"; exit 1; }
PGAPPNAME=porchlet-race-s2 psql "$db" -X -q -tA -v ON_ERROR_STOP=1 >"$work/r2" 2>&1 \
  -c "select 'deleted=' || private.delete_unused_invited_users('race-reinvited@example.test');" &
if wait_for porchlet-race-s2 "wait_event_type = 'Lock'"; then waited=waited; else waited=did-not-wait; fi
sql "insert into public.invitations (workspace_id, email, token_hash, invited_by)
       values ('$ws2', 'race-reinvited@example.test', extensions.digest('race-new', 'sha256'), '$owner');" >/dev/null
wait
kept=$(sql "select count(*) from auth.users where id = '$reinvited'")
check "cleanup waiting on a re-invited account sees the invitation committed meanwhile and keeps the account" \
  "$([ "$waited" = waited ] && [ "$kept" = 1 ] && grep -qx 'deleted=0' "$work/r2" && echo true)" \
  "$waited kept=$kept; session 1: $(tr '\n' ' ' <"$work/r1"); session 2: $(tr '\n' ' ' <"$work/r2")"

# 6. Withdraw against accept. Session 1 is the invited person accepting (it holds the invitation's
# row lock, from accept_invitation's `for update`, for 2 seconds); session 2 is the owner deleting
# that invitation, which waits on the lock. After session 1 commits, the delete policy's
# `accepted_at is null` is re-checked on the accepted row, so nothing is deleted.
tok=$(printf 'ab%.0s' $(seq 1 32))
sql "delete from public.invitations where workspace_id = '$ws2';
     insert into public.invitations (workspace_id, email, token_hash, invited_by)
       values ('$ws2', 'race-invitee@example.test', extensions.digest(decode('$tok', 'hex'), 'sha256'), '$owner');" >/dev/null
waited=$(race "$invitee" "select public.accept_invitation('$tok');" \
  "$owner" "with d as (delete from public.invitations where workspace_id = '$ws2' returning 1) select 'deleted=' || count(*) from d;" \
  "$work/w1" "$work/w2")
joined=$(count "^$ws2\$" "$work/w1")
kept=$(sql "select count(*) from public.invitations where workspace_id = '$ws2' and accepted_at is not null")
check "withdrawing an invitation while it is accepted waits, then deletes nothing; the accepted row stays" \
  "$([ "$waited" = waited ] && [ "$joined" = 1 ] && [ "$kept" = 1 ] && grep -qx 'deleted=0' "$work/w2" && echo true)" \
  "$waited joined=$joined kept=$kept; session 1: $(tr '\n' ' ' <"$work/w1"); session 2: $(tr '\n' ' ' <"$work/w2")"

# 7. The race matrix (ADR 0044). A row per function (by name and argument types, so an overload is
# a row of its own) that anon or authenticated can execute and that can write (volatile, in public
# or private), and per trigger function on a public or private table they can write. The database
# lists them, so a new one fails here until it gets a row. A column per change that takes away
# what such a function checks. In each case session 1 makes the change as the workspace's first
# owner and holds it for 2 seconds; session 2 calls the function as its caller. Session 2 must wait
# on a lock, then refuse with the cell's key. A cell that can't happen says "n/a: <why>"; where the
# why is a fact of the schema, holds[] states it as SQL that must return true. The fixture is set
# up again for every case.
proj=00000000-0000-4000-d000-0000000000aa
inv=00000000-0000-4000-e000-0000000000aa
mtok=$(printf 'cd%.0s' $(seq 1 32))
conflicts=(member-removal archive row-delete)
declare -A conflict_sql=(
  [member-removal]="delete from public.workspace_members where workspace_id = '$ws' and user_id = '%caller%'"
  [archive]="update public.projects set status = 'archived' where id = '$proj'"
)
declare -A caller call target expect holds fixture_extra
no_project="n/a: an invitation belongs to a workspace, not a project, so archiving a project changes nothing it checks"

rpc='public.create_invitation(uuid,text)'
caller[$rpc]=$owner2
call[$rpc]="select 'done' from public.create_invitation('$ws', 'matrix@example.test');"
expect[$rpc,member-removal]=not_allowed
expect[$rpc,archive]=$no_project
expect[$rpc,row-delete]="n/a: the API roles can't delete a workspace (no delete grant)"
holds[$rpc,row-delete]="select not has_table_privilege('anon', 'public.workspaces', 'delete')
                          and not has_table_privilege('authenticated', 'public.workspaces', 'delete')"

rpc='public.accept_invitation(text)'
caller[$rpc]=$invitee
call[$rpc]="select 'done' from public.accept_invitation('$mtok');"
expect[$rpc,member-removal]="n/a: the caller is not a member until this call makes it one"
expect[$rpc,archive]=$no_project
target[$rpc]="delete from public.invitations where id = '$inv'"
expect[$rpc,row-delete]=invitation_invalid

rpc='public.clear_unconfirmed_signup(uuid)'
caller[$rpc]=$owner2
call[$rpc]="select 'done' from public.clear_unconfirmed_signup('$inv');"
expect[$rpc,member-removal]=not_allowed
expect[$rpc,archive]=$no_project
target[$rpc]="delete from public.invitations where id = '$inv'"
expect[$rpc,row-delete]=not_allowed

# Files (issue #60, ADR 0036). add_file is the one point an upload is authorized, so it re-reads
# the membership and the project under their locks; finish_upload only records that the server's
# store landed, for the uploader, and checks neither (decision 2).
rpc='public.add_file(uuid,text,bigint,text)'
caller[$rpc]=$owner2
call[$rpc]="select 'done' from public.add_file('$proj', 'race.txt', 1, 'text/plain');"
expect[$rpc,member-removal]=not_allowed
expect[$rpc,archive]=project_archived
target[$rpc]="delete from public.projects where id = '$proj'"
expect[$rpc,row-delete]=not_allowed

rpc='public.finish_upload(uuid)'
caller[$rpc]=$owner2
expect[$rpc,member-removal]="n/a: the upload was authorized once, at add_file; finish_upload records only that the store landed (ADR 0036 decision 2; 120_files tests 48-49)"
expect[$rpc,archive]="n/a: as for member removal, archiving after add_file doesn't undo the upload (ADR 0036 decision 2)"
expect[$rpc,row-delete]="n/a: the API roles can't delete a file row (no delete grant; deletes are #62's start_delete and finish_delete)"
holds[$rpc,row-delete]="select not has_table_privilege('anon', 'public.files', 'delete')
                          and not has_table_privilege('authenticated', 'public.files', 'delete')"

# Deletes (issue #62, ADR 0036 decision 5). start_delete authorizes a delete once, under the
# workspace, membership and file row locks; finish_delete only records that the object is gone.
mfile=00000000-0000-4000-f000-0000000000aa
rpc='public.start_delete(uuid)'
caller[$rpc]=$owner2
fixture_extra[$rpc]="insert into public.files (id, workspace_id, project_id, kind, name, content_type, size_bytes, state, uploaded_by)
                       values ('$mfile', '$ws', '$proj', 'deliverable', 'race.txt', 'text/plain', 1, 'stored', '$owner2');"
call[$rpc]="select 'done' from public.start_delete('$mfile');"
expect[$rpc,member-removal]=not_allowed
expect[$rpc,archive]="n/a: archiving a project doesn't stop deletes (ADR 0036 decision 5); start_delete reads no project status"
expect[$rpc,row-delete]="n/a: the API roles can't delete a file row (no delete grant; start_delete against itself is check 12)"
holds[$rpc,row-delete]="select not has_table_privilege('anon', 'public.files', 'delete')
                          and not has_table_privilege('authenticated', 'public.files', 'delete')"

rpc='public.finish_delete(uuid)'
caller[$rpc]=$owner2
expect[$rpc,member-removal]="n/a: the delete was authorized once, at start_delete; finish_delete records only that the object is gone and reads no membership (ADR 0036 decision 5; 140_file_deletes tests 28-29)"
holds[$rpc,member-removal]="select position('workspace_members' in p.prosrc) = 0 and position('member_role' in p.prosrc) = 0
                              from pg_proc p where p.oid = 'public.finish_delete(uuid)'::regprocedure"
expect[$rpc,archive]="n/a: as for member removal; archiving doesn't stop deletes"
expect[$rpc,row-delete]="n/a: the API roles can't delete a file row (no delete grant)"
holds[$rpc,row-delete]="select not has_table_privilege('anon', 'public.files', 'delete')
                          and not has_table_privilege('authenticated', 'public.files', 'delete')"

rpc='public.create_workspace(text)'
caller[$rpc]=$owner
for c in "${conflicts[@]}"; do
  expect[$rpc,$c]="n/a: it makes a new workspace; its one check is the instance admin row, which only SQL as postgres changes (scripts/dev/make-admin.sql)"
done
for rpc in 'public.rate_limit_take(text,text,text[],integer[],integer[])' 'public.rate_limit_release(text,bigint[])'; do
  caller[$rpc]=$owner
  for c in "${conflicts[@]}"; do
    expect[$rpc,$c]="n/a: it belongs to no workspace; only the server calls it, with its key (ADR 0022)"
  done
done

rpc='private.invitations_after_delete()'
caller[$rpc]=$owner
expect[$rpc,member-removal]="n/a: it runs inside an invitation delete, which the delete policy decides; it checks no membership itself"
expect[$rpc,archive]=$no_project
expect[$rpc,row-delete]="n/a: it runs on that row's delete; its account cleanup re-checks under the account's row lock (check 5)"

matrix_fixture() {
  delete_rows
  sql "insert into auth.users (id, email, email_confirmed_at) values
         ('$owner', 'race-owner@example.test', now()), ('$owner2', 'race-owner2@example.test', now()),
         ('$invitee', 'race-invitee@example.test', now());
       insert into public.workspaces (id, name, created_by) values ('$ws', 'race', '$owner');
       insert into public.workspace_members (workspace_id, user_id, role)
         values ('$ws', '$owner', 'owner'), ('$ws', '$owner2', 'owner');
       insert into public.projects (id, workspace_id, name) values ('$proj', '$ws', 'race');
       insert into public.invitations (id, workspace_id, email, token_hash, invited_by)
         values ('$inv', '$ws', 'race-invitee@example.test', extensions.digest(decode('$mtok', 'hex'), 'sha256'), '$owner');" >/dev/null
}

listed=$(printf '%s\n' "${!caller[@]}" | sort)
callable=$(sql "select n.nspname || '.' || p.proname || '(' || replace(oidvectortypes(p.proargtypes), ' ', '') || ')'
                 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                 where n.nspname in ('public', 'private') and p.prokind in ('f', 'p') and p.provolatile = 'v'
                   and (has_function_privilege('anon', p.oid, 'execute')
                        or has_function_privilege('authenticated', p.oid, 'execute'))
                 union
                 select n.nspname || '.' || p.proname || '(' || replace(oidvectortypes(p.proargtypes), ' ', '') || ')'
                 from pg_trigger t join pg_class c on c.oid = t.tgrelid
                   join pg_namespace cn on cn.oid = c.relnamespace
                   join pg_proc p on p.oid = t.tgfoid join pg_namespace n on n.oid = p.pronamespace
                 where not t.tgisinternal and cn.nspname in ('public', 'private')
                   and (has_table_privilege('anon', c.oid, 'insert, update, delete, truncate')
                        or has_table_privilege('authenticated', c.oid, 'insert, update, delete, truncate'))" | sort -u)
check "race matrix lists exactly the functions the API roles can call or fire that can write" \
  "$([ "$listed" = "$callable" ] && echo true)" \
  "only in the database: $(comm -13 <(echo "$listed") <(echo "$callable") | tr '\n' ' ')only in the matrix: $(comm -23 <(echo "$listed") <(echo "$callable") | tr '\n' ' ')"

while read -r rpc; do
  for c in "${conflicts[@]}"; do
    want=${expect[$rpc,$c]:-}
    if [ -z "$want" ]; then
      check "matrix $rpc x $c" false "no case and no n/a reason"; continue
    fi
    if [[ $want == n/a:* ]]; then
      if [ -n "${holds[$rpc,$c]:-}" ]; then
        got=$(sql "${holds[$rpc,$c]}")
        check "matrix $rpc x $c ${want}" "$([ "$got" = t ] && echo true)" "no longer holds: ${holds[$rpc,$c]}"
      else
        echo "n/a  matrix $rpc x $c (${want#n/a: })"
      fi
      continue
    fi
    if [ "$c" = row-delete ]; then change=${target[$rpc]:-}; else change=${conflict_sql[$c]//%caller%/${caller[$rpc]}}; fi
    [ -n "$change" ] || { check "matrix $rpc x $c" false "no row to delete is set"; continue; }
    matrix_fixture
    [ -z "${fixture_extra[$rpc]:-}" ] || sql "${fixture_extra[$rpc]}" >/dev/null
    waited=$(race "$owner" "with c as ($change returning 1) select 'changed=' || count(*) from c;" \
      "${caller[$rpc]}" "${call[$rpc]}" "$work/m1" "$work/m2")
    check "matrix $rpc x $c: the call waits for the change, then refuses with $want" \
      "$([ "$waited" = waited ] && grep -qx 'changed=1' "$work/m1" && grep -q -- "$want" "$work/m2" \
           && ! grep -qx done "$work/m2" && echo true)" \
      "$waited; session 1: $(tr '\n' ' ' <"$work/m1"); session 2: $(tr '\n' ' ' <"$work/m2")"
  done
done <<<"$listed"

# 8. Lock order. Session 1 (as postgres, signed in as the second owner) holds the locks of
# private.member_role_locked for 2 seconds; session 2 deletes the account, then the workspace.
# Each delete must wait on a row lock at its own row (account, workspace), which it takes before
# its cascade reaches the membership. If the helper locked the membership first, the delete would
# wait inside its cascade, at workspace_members, and a call that went on to insert a row
# referencing the account or workspace would deadlock with it.
for parent in auth.users public.workspaces; do
  matrix_fixture
  [ "$parent" = auth.users ] && victim=$owner2 || victim=$ws
  PGAPPNAME=porchlet-race-s1 psql "$db" -X -q -tA -v ON_ERROR_STOP=1 >"$work/o1" 2>&1 <<SQL &
begin;
select set_config('request.jwt.claims', '{"sub":"$owner2","role":"authenticated"}', true);
select private.member_role_locked('$ws');
select pg_sleep(2);
commit;
SQL
  wait_for porchlet-race-s1 "state = 'active' and query like '%pg_sleep(2)%'" \
    || { echo "FAIL session 1 never reached its sleep"; exit 1; }
  PGAPPNAME=porchlet-race-s2 psql "$db" -X -q -tA -v ON_ERROR_STOP=1 >"$work/o2" 2>&1 \
    -c "delete from $parent where id = '$victim';" &
  waited_at=none
  if wait_for porchlet-race-s2 "wait_event_type = 'Lock'"; then
    waited_at=$(sql "select string_agg(distinct n.nspname || '.' || c.relname, ',') from pg_locks l
                       join pg_stat_activity a on a.pid = l.pid
                       join pg_class c on c.oid = l.relation join pg_namespace n on n.oid = c.relnamespace
                      where a.application_name = 'porchlet-race-s2' and l.locktype = 'tuple'")
  fi
  wait
  check "deleting $parent waits at its own row while member_role_locked holds its locks" \
    "$([ "$waited_at" = "$parent" ] && ! grep -q ERROR "$work/o1" "$work/o2" && echo true)" \
    "waited at: $waited_at; session 1: $(tr '\n' ' ' <"$work/o1"); session 2: $(tr '\n' ' ' <"$work/o2")"
done

# 9. Two add_file calls at once, by the workspace's two owners, when the workspace has room for one
# more 4 MiB file and not two (issue #61, ADR 0036 decision 2). The quota is decided under the
# workspace row lock; the two owners have separate hourly counts, so only that lock can help.
matrix_fixture
sql "insert into public.files (workspace_id, project_id, kind, name, content_type, size_bytes, state, uploaded_by)
       values ('$ws', '$proj', 'deliverable', 'seed', 'application/zip', 200000000 - 4194304 * 2 + 1, 'stored', '$owner');" >/dev/null
waited=$(race "$owner" "select 'added' from public.add_file('$proj', 'q1.zip', 4194304, 'application/zip');" \
  "$owner2" "select 'added' from public.add_file('$proj', 'q2.zip', 4194304, 'application/zip');" "$work/q1" "$work/q2")
added=$(count '^added$' "$work/q1" "$work/q2")
over=$(count 'quota_exceeded' "$work/q1" "$work/q2")
used=$(sql "select sum(size_bytes) from public.files where workspace_id = '$ws'")
check "parallel add_file with room for one: the second waits, one is added, the other gets quota_exceeded" \
  "$([ "$waited" = waited ] && [ "$added" = 1 ] && [ "$over" = 1 ] && [ "$used" -le 200000000 ] && echo true)" \
  "$waited added=$added over=$over used=$used; session 1: $(tr '\n' ' ' <"$work/q1"); session 2: $(tr '\n' ' ' <"$work/q2")"

# 10. Two add_file calls at once by one member in two workspaces, after 29 uploads this hour. The
# workspace row locks differ, so only the per-account lock keeps the hourly count in order.
matrix_fixture
proj2=00000000-0000-4000-d000-0000000000ab
sql "insert into public.workspaces (id, name, created_by) values ('$ws2', 'race 2', '$owner');
     insert into public.workspace_members (workspace_id, user_id, role) values ('$ws2', '$owner', 'owner');
     insert into public.projects (id, workspace_id, name) values ('$proj2', '$ws2', 'race 2');
     insert into private.file_uploads (user_id) select '$owner' from generate_series(1, 29);" >/dev/null
waited=$(race "$owner" "select 'added' from public.add_file('$proj', 'r1.txt', 1, 'text/plain');" \
  "$owner" "select 'added' from public.add_file('$proj2', 'r2.txt', 1, 'text/plain');" "$work/u1" "$work/u2")
added=$(count '^added$' "$work/u1" "$work/u2")
limited=$(count 'upload_rate_limited' "$work/u1" "$work/u2")
logged=$(sql "select count(*) from private.file_uploads where user_id = '$owner'")
check "parallel add_file in two workspaces at 29 this hour: the second waits, one is added, the other gets upload_rate_limited" \
  "$([ "$waited" = waited ] && [ "$added" = 1 ] && [ "$limited" = 1 ] && [ "$logged" = 30 ] && echo true)" \
  "$waited added=$added limited=$limited logged=$logged; session 1: $(tr '\n' ' ' <"$work/u1"); session 2: $(tr '\n' ' ' <"$work/u2")"

# 11. add_file refuses repeatable read.
matrix_fixture
rr=$(psql "$db" -X -tA 2>&1 <<SQL || true
begin isolation level repeatable read;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"$owner","role":"authenticated"}', true);
select * from public.add_file('$proj', 'rr.txt', 1, 'text/plain');
rollback;
SQL
)
check "add_file refuses repeatable read" \
  "$(grep -q 'add_file needs read committed, not repeatable read' <<<"$rr" && echo true)" "$rr"

# 12. Two start_delete calls at once on one stored file, by its two owners.
matrix_fixture
sql "insert into public.files (id, workspace_id, project_id, kind, name, content_type, size_bytes, state, uploaded_by)
       values ('$mfile', '$ws', '$proj', 'deliverable', 'd.txt', 'text/plain', 1, 'stored', '$owner');" >/dev/null
waited=$(race "$owner" "select 'started' from public.start_delete('$mfile');" \
  "$owner2" "select 'started' from public.start_delete('$mfile');" "$work/d1" "$work/d2")
started=$(count '^started$' "$work/d1" "$work/d2")
state=$(sql "select state from public.files where id = '$mfile'")
check "parallel start_delete: the second waits, both are accepted (the second as a retry), the row is deleting" \
  "$([ "$waited" = waited ] && [ "$started" = 2 ] && [ "$state" = deleting ] && echo true)" \
  "$waited started=$started state=$state; session 1: $(tr '\n' ' ' <"$work/d1"); session 2: $(tr '\n' ' ' <"$work/d2")"

# 13. start_delete on a storing row whose lease has passed, against finish_upload for it with the
# object in place. The delete holds the row lock; finish_upload waits, then finds it deleting.
matrix_fixture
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

exit "$fail"
