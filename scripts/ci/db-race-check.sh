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
#   7. two parallel register_file calls by two members of one workspace at the quota edge: the
#      second waits and counts the first one's file, not its larger reservation (M3 threat model T6);
#   8. two parallel start_upload calls by the two members when only one declared size fits:
#      exactly one gets a slot, the other gets quota_exceeded (open slots are reserved);
#   9. two parallel start_upload calls by one user in two workspaces with 29 slots made this hour:
#      exactly one gets a slot, the other gets hourly_upload_limit (only the per-user lock orders
#      them);
#  10. start_upload and register_file refuse repeatable read;
#  11. register_file takes the workspace row lock before the slot row, the order start_upload uses
#      (workspace, then the caller's old slots), so the two can't deadlock.
#  12-17. start_upload, register_file and set_approval while an archive of the project, or the
#      caller's removal from the workspace, is in progress: each call waits, then gets
#      project_archived or not_allowed (they read membership and the project with a share lock).
#  18-21. set_approval while its file is deleted, register_file while its object is removed,
#      start_upload while the bucket's size limit is being changed, and register_file while the
#      bucket's type list is being changed: each waits for the change
#      (every row an RPC reads before writing is read with a share lock).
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
proj=00000000-0000-4000-d000-0000000000aa
proj2=00000000-0000-4000-d000-0000000000ab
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
  # files restrict project deletes and slot rows outlive them (ADR 0033), so both go first, and
  # Supabase's trigger refuses SQL object deletes unless storage.allow_delete_query is set.
  sql "begin; set local storage.allow_delete_query = 'true';
       delete from storage.objects where bucket_id in ('uploads', 'deliverables') and name like '$ws%';
       delete from storage.objects where bucket_id in ('uploads', 'deliverables') and name like '$ws2%'; commit;
       delete from public.files where workspace_id in ('$ws', '$ws2');
       delete from private.upload_slots where workspace_id in ('$ws', '$ws2');
       delete from public.workspaces where id in ('$ws', '$ws2');
       delete from private.invitation_sends where user_id in ('$owner', '$owner2');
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

# 7. Two registrations at once at the quota edge. register_file counts every other open
# reservation, so two open slots can't both register past the quota; the workspace lock instead
# makes the second registration read the first one's result. The owner reserves 900 bytes and
# stores 400, the invitee reserves and stores 600, both while the workspace holds 2000, then the
# quota drops to 1000. The owner's registration fits (600 reserved + 400). The invitee's fits only
# once it waits and sees the owner's 400-byte file instead of the 900-byte reservation.
sql "update public.workspaces set storage_quota_bytes = 2000 where id = '$ws';
     insert into public.projects (id, workspace_id, name) values ('$proj', '$ws', 'race'), ('$proj2', '$ws2', 'race 2');
     insert into public.workspace_members (workspace_id, user_id, role) values ('$ws2', '$invitee', 'client')
       on conflict do nothing;" >/dev/null
slot() { # $1 user, $2 project, $3 declared size; prints the object path
  as_user "$1" "select object_path from public.start_upload('$2', 'race.pdf', $3);" | sed -n 2p
}
put() { # $1 path, $2 owner, $3 size: the client's upload and the server's copy (no owner, ADR 0035)
  sql "insert into storage.objects (bucket_id, name, owner_id, metadata) values
         ('uploads', '$1', '$2', '{\"size\": $3, \"mimetype\": \"application/pdf\"}'),
         ('deliverables', '$1', null, '{\"size\": $3, \"mimetype\": \"application/pdf\"}');" >/dev/null
}
p1=$(slot "$owner" "$proj" 900); p2=$(slot "$invitee" "$proj" 600)
sql "update public.workspaces set storage_quota_bytes = 1000 where id = '$ws';" >/dev/null
[[ $p1 == "$ws/$proj/"* && $p2 == "$ws/$proj/"* ]] || { echo "FAIL could not make the upload slots: $p1 $p2"; exit 1; }
put "$p1" "$owner" 400; put "$p2" "$invitee" 600
waited=$(race "$owner" "select 'registered' from public.register_file('$p1');" \
  "$invitee" "select 'registered' from public.register_file('$p2');" "$work/f1" "$work/f2")
registered=$(count '^registered$' "$work/f1" "$work/f2")
capped=$(count 'quota_exceeded' "$work/f1" "$work/f2")
used=$(sql "select coalesce(sum(size_bytes), 0) from public.files where workspace_id = '$ws'")
check "parallel registrations at the quota edge: the second waits, sees the first file, and both register" \
  "$([ "$waited" = waited ] && [ "$registered" = 2 ] && [ "$capped" = 0 ] && [ "$used" = 1000 ] && echo true)" \
  "$waited registered=$registered capped=$capped used=$used; session 1: $(tr '\n' ' ' <"$work/f1"); session 2: $(tr '\n' ' ' <"$work/f2")"

# 8. Two upload starts at once by the two members, 1000 bytes used of 1300, 300 declared each.
sql "delete from private.upload_slots where workspace_id = '$ws' and registered_at is null;
     update public.workspaces set storage_quota_bytes = 1300 where id = '$ws';" >/dev/null
waited=$(race "$owner" "select 'started' from public.start_upload('$proj', 'a.pdf', 300);" \
  "$invitee" "select 'started' from public.start_upload('$proj', 'b.pdf', 300);" "$work/s1" "$work/s2")
started=$(count '^started$' "$work/s1" "$work/s2")
capped=$(count 'quota_exceeded' "$work/s1" "$work/s2")
open=$(sql "select count(*) from private.upload_slots where workspace_id = '$ws' and registered_at is null")
check "parallel upload starts when one fits the quota: the second waits, one gets a slot, the other gets quota_exceeded" \
  "$([ "$waited" = waited ] && [ "$started" = 1 ] && [ "$capped" = 1 ] && [ "$open" = 1 ] && echo true)" \
  "$waited started=$started capped=$capped open=$open; session 1: $(tr '\n' ' ' <"$work/s1"); session 2: $(tr '\n' ' ' <"$work/s2")"

# 9. One user, two workspaces (so the workspace row locks differ), 29 slots this hour.
sql "delete from private.upload_slots where user_id = '$invitee';
     insert into private.upload_slots (id, workspace_id, project_id, user_id, object_path, file_name, declared_bytes,
                                       membership_id)
       select g.id, '$ws2', '$proj2', '$invitee', '$ws2/$proj2/' || g.id, 'old.pdf', 0,
              (select m.membership_id from public.workspace_members m where m.workspace_id = '$ws2' and m.user_id = '$invitee')
         from (select gen_random_uuid() id from generate_series(1, 29)) g;" >/dev/null
waited=$(race "$invitee" "select 'started' from public.start_upload('$proj', 'c.pdf', 0);" \
  "$invitee" "select 'started' from public.start_upload('$proj2', 'd.pdf', 0);" "$work/u1" "$work/u2")
started=$(count '^started$' "$work/u1" "$work/u2")
capped=$(count 'hourly_upload_limit' "$work/u1" "$work/u2")
slots=$(sql "select count(*) from private.upload_slots where user_id = '$invitee'")
check "parallel upload starts in two workspaces at 29 this hour: the second waits, one gets a slot, the other gets hourly_upload_limit" \
  "$([ "$waited" = waited ] && [ "$started" = 1 ] && [ "$capped" = 1 ] && [ "$slots" = 30 ] && echo true)" \
  "$waited started=$started capped=$capped slots=$slots; session 1: $(tr '\n' ' ' <"$work/u1"); session 2: $(tr '\n' ' ' <"$work/u2")"

# 10. Repeatable read is refused by both (their counts would come from an old snapshot).
for call in "select * from public.start_upload('$proj', 'rr.pdf', 0)" "select public.register_file('$p2')"; do
  fn=${call#select * from public.}; fn=${fn#select public.}; fn=${fn%%(*}
  rr=$(psql "$db" -X -tA 2>&1 <<SQL || true
begin isolation level repeatable read;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"$owner","role":"authenticated"}', true);
$call;
rollback;
SQL
)
  check "$fn refuses repeatable read" \
    "$(grep -q "$fn needs read committed, not repeatable read" <<<"$rr" && echo true)" "$rr"
done

# 11. Lock order. Session 1 stands in for start_upload: it takes the workspace row lock, holds it
# 2 seconds, then deletes one of the caller's slots (as start_upload's cleanup does). Session 2
# registers that slot. With the slot locked first, session 2 would hold the slot and wait for the
# workspace while session 1 waits for the slot: a deadlock. Locking the workspace first, session 2
# waits, then finds the slot gone.
sql "delete from private.upload_slots where user_id = '$invitee';" >/dev/null # check 9 left the hourly cap full
p3=$(slot "$invitee" "$proj" 0)
[[ $p3 == "$ws/$proj/"* ]] || { echo "FAIL could not make the upload slot: $p3"; exit 1; }
put "$p3" "$invitee" 0
PGAPPNAME=porchlet-race-s1 psql "$db" -X -q -tA -v ON_ERROR_STOP=1 >"$work/l1" 2>&1 <<SQL &
begin;
select 1 from public.workspaces where id = '$ws' for no key update;
select pg_sleep(2);
delete from private.upload_slots where object_path = '$p3';
commit;
SQL
wait_for porchlet-race-s1 "state = 'active' and query like '%pg_sleep(2)%'" \
  || { echo "FAIL session 1 never reached its sleep"; exit 1; }
as_user "$invitee" "select public.register_file('$p3');" 0 porchlet-race-s2 >"$work/l2" &
if wait_for porchlet-race-s2 "wait_event_type = 'Lock'"; then waited=waited; else waited=did-not-wait; fi
wait
check "register_file waits on the workspace lock, then finds the slot gone; no deadlock" \
  "$([ "$waited" = waited ] && ! grep -q deadlock "$work/l1" "$work/l2" && grep -q not_allowed "$work/l2" && echo true)" \
  "$waited; session 1: $(tr '\n' ' ' <"$work/l1"); session 2: $(tr '\n' ' ' <"$work/l2")"
sql "begin; set local storage.allow_delete_query = 'true'; delete from storage.objects where name = '$p3'; commit;" >/dev/null

# 12-17. Session 1 (postgres) archives the project or removes the caller, holding its transaction
# 2 seconds. Session 2 calls the RPC, whose plain checks still see the old rows: it must wait on
# its share lock, then see the change. With plain reads it wouldn't wait and the write would go in.
sql "update public.workspaces set storage_quota_bytes = 209715200 where id = '$ws';
     delete from private.upload_slots where user_id = '$invitee';
     insert into public.files (id, workspace_id, project_id, object_path, object_id, file_name, size_bytes, kind, uploaded_by)
       values ('00000000-0000-4000-e000-0000000000aa', '$ws', '$proj', '$ws/$proj/00000000-0000-4000-e000-0000000000aa',
               gen_random_uuid(), 'd.pdf', 1, 'deliverable', '$owner')
       on conflict (id) do nothing;" >/dev/null
archive="update public.projects set status = 'archived' where id = '$proj';"
remove="delete from public.workspace_members where workspace_id = '$ws' and user_id = '$invitee';"
restore="update public.projects set status = 'active' where id = '$proj';
         insert into public.workspace_members (workspace_id, user_id, role) values ('$ws', '$invitee', 'client')
           on conflict do nothing;"
# held $1 label, $2 SQL session 1 runs and holds for 2 s, $3 the caller's call, $4 the expected
# output, $5 how session 1 ends (commit, or rollback to leave nothing changed)
held() {
  PGAPPNAME=porchlet-race-s1 psql "$db" -X -q -tA -v ON_ERROR_STOP=1 >"$work/z1" 2>&1 <<SQL &
begin;
$2
select pg_sleep(2);
${5:-commit};
SQL
  wait_for porchlet-race-s1 "state = 'active' and query like '%pg_sleep(2)%'" \
    || { echo "FAIL session 1 never reached its sleep: $(tr '\n' ' ' <"$work/z1")"; exit 1; }
  as_user "$invitee" "$3" 0 porchlet-race-s2 >"$work/z2" &
  if wait_for porchlet-race-s2 "wait_event_type = 'Lock'"; then waited=waited; else waited=did-not-wait; fi
  wait
  check "$1: waits, then gets ${6:-$4}" \
    "$([ "$waited" = waited ] && grep -q "$4" "$work/z2" && echo true)" \
    "$waited; session 2: $(tr '\n' ' ' <"$work/z2")"
}
register_call() { # makes a 0-byte upload for the invitee; prints the register_file call. Runs in
  # $(...), so a setup failure returns non-zero and each caller stops the script.
  local pr; pr=$(slot "$invitee" "$proj" 0)
  [[ $pr == "$ws/$proj/"* ]] || { echo "FAIL could not make the upload slot: $pr" >&2; return 1; }
  put "$pr" "$invitee" 0
  echo "select public.register_file('$pr');"
}
n=12
declare -A what=([archive]="the project's archive" [remove]="the member's removal")
for change in archive remove; do
  for rpc in start_upload register_file set_approval; do
    case $rpc in
      start_upload) call="select object_path from public.start_upload('$proj', 'late.pdf', 0);" ;;
      register_file) call=$(register_call) || exit 1 ;;
      set_approval) call="select public.set_approval('00000000-0000-4000-e000-0000000000aa', 'approved', null);" ;;
    esac
    if [ $change = archive ]; then sql1=$archive; want=project_archived; else sql1=$remove; want=not_allowed; fi
    held "$n. $rpc while ${what[$change]} is in progress" "$sql1" "$call" "$want"
    sql "$restore" >/dev/null
    n=$((n + 1))
  done
done

# 18-21. The other rows the RPCs read before writing, each held by session 1 the same way.
held "18. set_approval while the file's delete is in progress" \
  "delete from public.files where id = '00000000-0000-4000-e000-0000000000aa';" \
  "select public.set_approval('00000000-0000-4000-e000-0000000000aa', 'approved', null);" not_allowed
call=$(register_call) || exit 1; pr=$(sed -E "s/.*register_file\('([^']+)'\).*/\1/" <<<"$call")
held "19. register_file while the server's copy is being removed" \
  "set local storage.allow_delete_query = 'true'; delete from storage.objects where bucket_id = 'deliverables' and name = '$pr';" \
  "$call" upload_missing
call=$(register_call) || exit 1; pr=$(sed -E "s/.*register_file\('([^']+)'\).*/\1/" <<<"$call")
held "19b. register_file while the upload itself is being removed" \
  "set local storage.allow_delete_query = 'true'; delete from storage.objects where bucket_id = 'uploads' and name = '$pr';" \
  "$call" upload_missing
# Session 1 rolls back, so the bucket is never left changed (even if this script is killed); the
# check is that the call waited for it, then went on with the limit as it is.
held "20. start_upload while a change to the bucket's size limit is in progress" \
  "update storage.buckets set file_size_limit = 10 where id = 'deliverables';" \
  "select object_path from public.start_upload('$proj', 'big.pdf', 100);" "^$ws/$proj/" rollback "a slot (the change was rolled back)"
call=$(register_call) || exit 1
held "21. register_file while a change to the bucket's type list is in progress" \
  "update storage.buckets set allowed_mime_types = array['image/png'] where id = 'deliverables';" \
  "$call" '^[0-9a-f-]\{36\}$' rollback "the file id (the change was rolled back)"

# 22. start_upload's cleanup of day-old slots can touch rows of other workspaces and other users,
# which no lock it holds covers, so it skips rows another transaction holds instead of waiting on
# them (two calls meeting there can't deadlock). Session 1 holds one of the invitee's old slots.
sql "insert into private.upload_slots (id, workspace_id, project_id, user_id, object_path, file_name, declared_bytes,
                                       created_at, expires_at, membership_id)
     values ('00000000-0000-4000-e000-0000000000bb', '$ws2', '$proj2', '$invitee',
             '$ws2/$proj2/00000000-0000-4000-e000-0000000000bb', 'old.pdf', 0, now() - interval '25 hours',
             now() - interval '23 hours',
             (select m.membership_id from public.workspace_members m where m.workspace_id = '$ws2' and m.user_id = '$invitee'));" >/dev/null
PGAPPNAME=porchlet-race-s1 psql "$db" -X -q -tA -v ON_ERROR_STOP=1 >"$work/k1" 2>&1 <<SQL &
begin;
select 1 from private.upload_slots where id = '00000000-0000-4000-e000-0000000000bb' for update;
select pg_sleep(2);
commit;
SQL
wait_for porchlet-race-s1 "state = 'active' and query like '%pg_sleep(2)%'" \
  || { echo "FAIL session 1 never reached its sleep: $(tr '\n' ' ' <"$work/k1")"; exit 1; }
as_user "$invitee" "select 'started' from public.start_upload('$proj', 'k.pdf', 0);" 0 porchlet-race-s2 >"$work/k2" &
if wait_for porchlet-race-s2 "wait_event_type = 'Lock'"; then waited=waited; else waited=did-not-wait; fi
wait
left=$(sql "select count(*) from private.upload_slots where id = '00000000-0000-4000-e000-0000000000bb'")
check "22. start_upload skips a day-old slot another transaction holds: no wait, the row is left for a later call" \
  "$([ "$waited" = did-not-wait ] && grep -q '^started$' "$work/k2" && [ "$left" = 1 ] && echo true)" \
  "$waited left=$left; session 2: $(tr '\n' ' ' <"$work/k2")"

sql "begin; set local storage.allow_delete_query = 'true';
     delete from storage.objects where bucket_id in ('uploads', 'deliverables') and name like '$ws%'; commit;
     delete from public.approvals where user_id = '$invitee';" >/dev/null

exit "$fail"
