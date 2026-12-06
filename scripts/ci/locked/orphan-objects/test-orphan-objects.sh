#!/usr/bin/env bash
# Locked test (ADR 0049) for issue #152, spec #147 US8 and D9, ADR 0057, ADR 0036 invariant I4:
# scripts/ops/orphan-objects.mjs, run by an operator as
#   SUPABASE_URL=... SUPABASE_SECRET_KEY=... DATABASE_URL=... node scripts/ops/orphan-objects.mjs [--delete] [--min-age-hours N]
# lists the objects of the `deliverables` bucket that are older than N hours (default 24) and that
# no `files.object_path` names, one object name per line on stdout and nothing else there. By default
# it deletes nothing; with --delete it removes exactly those objects (through the Storage API: a SQL
# delete on storage.objects is refused) and prints the same names. An object with a files row (in any
# state) and an object younger than the limit are never listed or removed.
# Run from anywhere; needs psql, curl, node and the full local stack (npx supabase start, with
# Storage). Like the other gate self-tests it fails (never skips) when the script or the stack is
# missing. Overrides: SUPABASE_URL, SUPABASE_SECRET_KEY, DB_URL (else `npx supabase status`).
set -euo pipefail

cd "$(git rev-parse --show-toplevel)"
script=scripts/ops/orphan-objects.mjs
fail=0
check() { # check <description> <true|false> [detail]
  if [ "$2" = true ]; then echo "ok   $1"; else echo "FAIL $1${3:+ ($3)}"; fail=1; fi
}

[ -f "$script" ] || { echo "FAIL $script does not exist"; exit 1; }
if [ -z "${SUPABASE_URL:-}" ] || [ -z "${SUPABASE_SECRET_KEY:-}" ] || [ -z "${DB_URL:-}" ]; then
  status=$(npx supabase status -o json) || { echo "FAIL no local stack; run npx supabase start"; exit 1; }
  SUPABASE_URL=${SUPABASE_URL:-$(jq -er '.API_URL' <<<"$status")}
  SUPABASE_SECRET_KEY=${SUPABASE_SECRET_KEY:-$(jq -er '.SECRET_KEY' <<<"$status")}
  DB_URL=${DB_URL:-$(jq -er '.DB_URL' <<<"$status")}
fi
case "$SUPABASE_URL" in http://127.0.0.1:*|http://localhost:*) ;; *) echo "FAIL refusing: $SUPABASE_URL is not a local stack"; exit 1 ;; esac
export SUPABASE_URL SUPABASE_SECRET_KEY
export DATABASE_URL=$DB_URL

sql() { psql "$DB_URL" -X -tA -v ON_ERROR_STOP=1 -c "$1"; }
sql 'select 1' >/dev/null || { echo "FAIL no database at $DB_URL"; exit 1; }

user=00000000-0000-4000-a000-000000115201
ws=00000000-0000-4000-a000-000000115202
proj=00000000-0000-4000-a000-000000115203
file_stored=00000000-0000-4000-a000-000000115204
file_storing=00000000-0000-4000-a000-000000115205
# Object names are <workspace>/<project>/<id>, as the app writes them.
with_row=$ws/$proj/$file_stored            # old, has a row (stored)
with_row_storing=$ws/$proj/$file_storing   # old, has a row (storing)
orphan_old=$ws/$proj/00000000-0000-4000-a000-0000001152a1    # 48 hours old, no row
orphan_old2=$ws/$proj/00000000-0000-4000-a000-0000001152a2   # 30 hours old, no row
orphan_23h=$ws/$proj/00000000-0000-4000-a000-0000001152a3    # 23 hours old, no row
orphan_young=$ws/$proj/00000000-0000-4000-a000-0000001152a4  # just stored, no row
all_objects=("$with_row" "$with_row_storing" "$orphan_old" "$orphan_old2" "$orphan_23h" "$orphan_young")

api() { curl -s -o /dev/null -w '%{http_code}' -H "apikey: $SUPABASE_SECRET_KEY" "$@"; }
object_status() { api "$SUPABASE_URL/storage/v1/object/authenticated/deliverables/$1"; }
in_table() { sql "select count(*) from storage.objects where bucket_id = 'deliverables' and name = '$1'"; }
remove_object() { api -X DELETE "$SUPABASE_URL/storage/v1/object/deliverables/$1" >/dev/null || true; }

cleanup() {
  rm -f "${body:-}" "${body:-}.err"
  for o in "${all_objects[@]}"; do remove_object "$o"; done
  sql "delete from public.files where workspace_id = '$ws';
       delete from public.projects where workspace_id = '$ws';
       delete from public.workspaces where id = '$ws';
       delete from auth.users where id = '$user'" >/dev/null || true
}
trap cleanup EXIT
cleanup

body=$(mktemp)
printf '%%PDF-1.4 orphan-objects test\n' >"$body"
store() {
  code=$(api -X POST -H "Content-Type: application/pdf" --data-binary "@$body" "$SUPABASE_URL/storage/v1/object/deliverables/$1")
  [ "$code" = 200 ] || { echo "FAIL could not store $1 (HTTP $code)"; exit 1; }
}
for o in "${all_objects[@]}"; do store "$o"; done
# Age them as the postgres role (the Storage API stamps every object with the current time).
sql "update storage.objects set created_at = now() - interval '48 hours', updated_at = now() - interval '48 hours'
       where bucket_id = 'deliverables' and name in ('$with_row', '$with_row_storing', '$orphan_old');
     update storage.objects set created_at = now() - interval '30 hours', updated_at = now() - interval '30 hours'
       where bucket_id = 'deliverables' and name = '$orphan_old2';
     update storage.objects set created_at = now() - interval '23 hours', updated_at = now() - interval '23 hours'
       where bucket_id = 'deliverables' and name = '$orphan_23h'" >/dev/null
sql "insert into auth.users (id, email, email_confirmed_at) values ('$user', 'orphan-objects@example.test', now());
     insert into public.workspaces (id, name, created_by) values ('$ws', 'orphan test', '$user');
     insert into public.projects (id, workspace_id, name) values ('$proj', '$ws', 'p');
     insert into public.files (id, workspace_id, project_id, kind, name, content_type, size_bytes, state, uploaded_by) values
       ('$file_stored', '$ws', '$proj', 'deliverable', 'a.pdf', 'application/pdf', 30, 'stored', '$user'),
       ('$file_storing', '$ws', '$proj', 'deliverable', 'b.pdf', 'application/pdf', 30, 'storing', '$user')" >/dev/null
check "the fixture has 6 objects, 2 of them with a files row" \
  "$([ "$(sql "select count(*) from storage.objects where bucket_id = 'deliverables' and name like '$ws/%'")" = 6 ] && echo true)"

run() { node "$script" "$@" 2>"$body.err"; }
sorted() { LC_ALL=C sort; }
expected() { printf '%s\n' "$@" | sorted; }
gone() { [ "$(object_status "$1")" != 200 ] && [ "$(in_table "$1")" = 0 ]; }
present() { [ "$(object_status "$1")" = 200 ] && [ "$(in_table "$1")" = 1 ]; }
all_present() { for o in "$@"; do present "$o" || return 1; done; }

# Dry run, default age 24 h: the two old orphans, nothing else, nothing deleted.
out=$(run) && rc=0 || rc=$?
check "a dry run exits 0" "$([ "$rc" = 0 ] && echo true)" "exit $rc: $(cat "$body.err")"
check "a dry run prints only the two orphans older than 24 hours, one name per line" \
  "$([ "$(sorted <<<"$out")" = "$(expected "$orphan_old" "$orphan_old2")" ] && echo true)" "got: $(tr '\n' '|' <<<"$out")"
check "a dry run deletes nothing (all 6 objects still there, in the table and in Storage)" \
  "$(all_present "${all_objects[@]}" && echo true)"

# --min-age-hours changes the limit: at 1 hour the 23-hour object is old enough, the new one isn't.
out=$(run --min-age-hours 1) && rc=0 || rc=$?
check "--min-age-hours 1 (dry run) also lists the 23-hour orphan, never the new one or one with a row" \
  "$([ "$rc" = 0 ] && [ "$(sorted <<<"$out")" = "$(expected "$orphan_old" "$orphan_old2" "$orphan_23h")" ] && echo true)" "exit $rc: $(tr '\n' '|' <<<"$out")"
check "that dry run deleted nothing" "$(all_present "${all_objects[@]}" && echo true)"

# --delete, default age: exactly the two old orphans go.
out=$(run --delete) && rc=0 || rc=$?
check "--delete exits 0" "$([ "$rc" = 0 ] && echo true)" "exit $rc: $(cat "$body.err")"
check "--delete prints the names it removed, the two old orphans" \
  "$([ "$(sorted <<<"$out")" = "$(expected "$orphan_old" "$orphan_old2")" ] && echo true)" "got: $(tr '\n' '|' <<<"$out")"
check "the two old orphans are gone (table and Storage)" "$(gone "$orphan_old" && gone "$orphan_old2" && echo true)"
check "objects with a row (stored or storing), the 23-hour orphan and the new one all stay" \
  "$(all_present "$with_row" "$with_row_storing" "$orphan_23h" "$orphan_young" && echo true)"
check "the files rows are untouched" \
  "$([ "$(sql "select count(*) from public.files where workspace_id = '$ws'")" = 2 ] && echo true)"

# A second run finds nothing and still exits 0.
out=$(run --delete) && rc=0 || rc=$?
check "a second --delete run prints nothing and exits 0" "$([ "$rc" = 0 ] && [ -z "$out" ] && echo true)" "exit $rc: $out"

# --delete with --min-age-hours 1: the 23-hour orphan goes too; the new one and the rows stay.
out=$(run --delete --min-age-hours 1) && rc=0 || rc=$?
check "--delete --min-age-hours 1 removes the 23-hour orphan and prints only it" \
  "$([ "$rc" = 0 ] && [ "$out" = "$orphan_23h" ] && gone "$orphan_23h" && echo true)" "exit $rc: $out"
check "the new orphan and both objects with rows still stay" \
  "$(all_present "$orphan_young" "$with_row" "$with_row_storing" && echo true)"

# Bad input is refused without deleting anything.
out=$(run --delete --min-age-hours nope) && rc=0 || rc=$?
check "a --min-age-hours that is not a number fails (non-zero) and deletes nothing" \
  "$([ "$rc" != 0 ] && all_present "$orphan_young" "$with_row" && echo true)" "exit $rc: $out"
out=$(env -u SUPABASE_SECRET_KEY node "$script" --delete 2>&1) && rc=0 || rc=$?
check "without SUPABASE_SECRET_KEY it fails (non-zero) and deletes nothing" \
  "$([ "$rc" != 0 ] && all_present "$orphan_young" "$with_row" && echo true)" "exit $rc: $out"

exit "$fail"
