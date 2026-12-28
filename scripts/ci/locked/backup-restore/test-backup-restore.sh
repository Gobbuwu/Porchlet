#!/usr/bin/env bash
# Locked test (ADR 0049) for audit #268, spec #260 US8 and D8: the operator's backup and restore.
#   DATABASE_URL=... SUPABASE_URL=... SUPABASE_SECRET_KEY=... scripts/ops/backup.sh <new folder>
#   DATABASE_URL=... SUPABASE_URL=... SUPABASE_SECRET_KEY=... scripts/ops/restore.sh <folder>
# backup.sh writes every row Porchlet needs (public, private, and the accounts in auth) and every
# stored file into a folder only its owner can read. restore.sh puts them into a new instance with
# the same migrations and nobody in it, all rows or none, and refuses anything else untouched.
# Run from anywhere on a FRESH local stack with Storage (npx supabase start, nobody signed up): it
# empties the stack to restore into it, so it refuses to start when there is an account it didn't
# make. Like the other gate self-tests it fails (never skips) when a script or the stack is missing.
# Overrides: SUPABASE_URL, SUPABASE_SECRET_KEY, DB_URL (else `npx supabase status`).
set -euo pipefail

cd "$(git rev-parse --show-toplevel)"
backup=scripts/ops/backup.sh
restore=scripts/ops/restore.sh
fail=0
check() { # check <description> <true|false> [detail]
  if [ "$2" = true ]; then echo "ok   $1"; else echo "FAIL $1${3:+ ($3)}"; fail=1; fi
}

for script in "$backup" "$restore"; do
  [ -x "$script" ] || { echo "FAIL $script does not exist or can't be run"; exit 1; }
done
if [ -z "${SUPABASE_URL:-}" ] || [ -z "${SUPABASE_SECRET_KEY:-}" ] || [ -z "${DB_URL:-}" ]; then
  status=$(npx supabase status -o json) || { echo "FAIL no local stack; run npx supabase start"; exit 1; }
  SUPABASE_URL=${SUPABASE_URL:-$(jq -er '.API_URL' <<<"$status")}
  SUPABASE_SECRET_KEY=${SUPABASE_SECRET_KEY:-$(jq -er '.SECRET_KEY' <<<"$status")}
  DB_URL=${DB_URL:-$(jq -er '.DB_URL' <<<"$status")}
fi
case "$SUPABASE_URL" in http://127.0.0.1:*|http://localhost:*) ;; *) echo "FAIL refusing: $SUPABASE_URL is not a local stack"; exit 1 ;; esac
[[ $DB_URL =~ @(127\.0\.0\.1|localhost):[0-9]+/ ]] || { echo "FAIL refusing: the database is not a local stack"; exit 1; }
export SUPABASE_URL SUPABASE_SECRET_KEY DATABASE_URL=$DB_URL

sql() { psql "$DB_URL" -X -q -tA -v ON_ERROR_STOP=1 -c "$1"; }
[ "$(sql 'select count(*) from auth.users')" = 0 ] ||
  { echo "FAIL this test empties the stack and there are accounts on it; run it on a fresh one (npx supabase db reset)"; exit 1; }

email="backup-restore@example.test"
password="correct horse battery 268"
ws=00000000-0000-4000-a000-000000268002
proj=00000000-0000-4000-a000-000000268003
file_a=00000000-0000-4000-a000-000000268004
file_b=00000000-0000-4000-a000-000000268005
tmp=$(mktemp -d)
dir=$tmp/backup
key_hash=$(sql "select encode(key_hash, 'hex') from private.rate_limit_key")

api() { curl -s -H "apikey: $SUPABASE_SECRET_KEY" "$@"; }
object_url() { echo "$SUPABASE_URL/storage/v1/object/${2:-}deliverables/$ws/$proj/$1"; }
# Back to a new instance: no accounts, rows or objects, and another rate-limit key hash.
empty_stack() {
  for f in "$file_a" "$file_b"; do api -o /dev/null -X DELETE "$(object_url "$f")" || true; done
  sql "delete from public.approvals; delete from public.files; delete from public.invitations; delete from public.projects;
       delete from public.workspace_members; delete from public.workspaces;
       delete from private.invitation_sends; delete from private.file_uploads; delete from private.rate_limit_hits;
       update private.instance set admin_user_id = null, setup_completed_at = null;
       insert into private.rate_limit_key (key_hash) values (decode(repeat('aa', 32), 'hex'))
         on conflict (id) do update set key_hash = excluded.key_hash;
       delete from auth.users;"
}
# shellcheck disable=SC2317,SC2329 # the trap below runs it
cleanup() {
  empty_stack || true
  if [ -n "$key_hash" ]; then sql "update private.rate_limit_key set key_hash = decode('$key_hash', 'hex')" || true
  else sql "delete from private.rate_limit_key" || true; fi
  rm -rf "$tmp"
}
trap cleanup EXIT

# One instance in use: an account made by Supabase Auth, with a password and an authenticator, and
# text that breaks a careless dump (commas, quotes, a newline, an empty string beside a null, and a
# line that is only \. which ends psql's COPY data).
user=$(api -X POST -H 'content-type: application/json' -d "{\"email\":\"$email\",\"password\":\"$password\",\"email_confirm\":true}" \
  "$SUPABASE_URL/auth/v1/admin/users" | jq -er .id) || { echo "FAIL could not make the account"; exit 1; }
printf '%%PDF-1.4 backup test a\n\000\001\377 bytes' >"$tmp/a"
printf 'plain, "text" b\n' >"$tmp/b"
size_a=$(wc -c <"$tmp/a" | tr -d ' ') size_b=$(wc -c <"$tmp/b" | tr -d ' ')
sql "insert into auth.mfa_factors (id, user_id, friendly_name, factor_type, status, created_at, updated_at, secret)
       values (gen_random_uuid(), '$user', 'phone', 'totp', 'verified', now(), now(), 'JBSWY3DPEHPK3PXP');
     update public.profiles set display_name = 'O''Brien, \"Bo\"' where id = '$user';
     insert into public.workspaces (id, name, created_by) values ('$ws', 'Ünï, \"quoted\" \\N', '$user');
     insert into public.workspace_members (workspace_id, user_id, role) values ('$ws', '$user', 'owner');
     insert into public.projects (id, workspace_id, name) values ('$proj', '$ws', 'NULL');
     insert into public.files (id, workspace_id, project_id, kind, name, content_type, size_bytes, state, uploaded_by) values
       ('$file_a', '$ws', '$proj', 'deliverable', 'a.pdf', 'application/pdf', $size_a, 'stored', '$user'),
       ('$file_b', '$ws', '$proj', 'deliverable', 'b, \"b\".txt', 'text/plain', $size_b, 'stored', '$user');
     insert into public.approvals (file_id, client_id, decision, comment)
       values ('$file_a', '$user', 'changes_requested', E'line one\\n\\\\.\\nline \"two\", and three');
     insert into private.file_uploads (user_id) select '$user' from generate_series(1, 3);
     update private.instance set admin_user_id = '$user', setup_completed_at = now();
     insert into private.rate_limit_key (key_hash) values (decode(repeat('bb', 32), 'hex'))
       on conflict (id) do update set key_hash = excluded.key_hash;"
store() { # store <file id> <body> <type>
  code=$(api -o /dev/null -w '%{http_code}' -X POST -H "Content-Type: $3" --data-binary "@$2" "$(object_url "$1")")
  [ "$code" = 200 ] || { echo "FAIL could not store $1 (HTTP $code)"; exit 1; }
}
store "$file_a" "$tmp/a" application/pdf
store "$file_b" "$tmp/b" text/plain

# Every row of every table that must come back, as text, so any lost or changed value shows.
# private.rate_limit_hits is left out: IP addresses kept for a day, of no use in a new instance.
snapshot() {
  local t
  for t in $(sql "select format('%I.%I', schemaname, tablename) from pg_tables
                   where schemaname in ('public', 'private') and tablename <> 'rate_limit_hits' order by 1") \
           auth.users auth.identities auth.mfa_factors; do
    echo "== $t"
    sql "select to_jsonb(t) from $t t order by to_jsonb(t)::text"
  done
}
signs_in() {
  api -X POST -H 'content-type: application/json' -d "{\"email\":\"$email\",\"password\":\"$password\"}" \
    "$SUPABASE_URL/auth/v1/token?grant_type=password" | jq -e .access_token >/dev/null
}
objects() { sql "select count(*) from storage.objects where bucket_id = 'deliverables'"; }
# Signed in while the backup runs, so a session has a chance to leak into it.
signs_in || { echo "FAIL the account can't sign in before the backup"; exit 1; }
session=$(sql 'select id from auth.sessions')
snapshot >"$tmp/before"

# Backup.
out=$("$backup" "$dir" 2>&1) && rc=0 || rc=$?
check "backup.sh exits 0" "$([ "$rc" = 0 ] && echo true)" "exit $rc: $out"
check "only the owner can read the backup" "$([ "$(stat -c %a "$dir" 2>/dev/null)" = 700 ] && echo true)"
check "the backup prints no secret" "$(grep -qF -e "$SUPABASE_SECRET_KEY" -e JBSWY3DPEHPK3PXP <<<"$out" || echo true)"
check "the backup holds no session, one-time token or IP counter table" \
  "$(grep -qE 'sessions|refresh_tokens|one_time_tokens|rate_limit_hits' <<<"$(find "$dir" 2>/dev/null)" || echo true)"
check "the backup holds nothing of the open session, in any file" \
  "$([ -n "$session" ] && [ -d "$dir" ] && ! grep -rqF -e "$session" -e refresh_token "$dir" && echo true)"
"$backup" "$dir" >/dev/null 2>&1 && rc=0 || rc=$?
check "backup.sh refuses a folder that exists" "$([ "$rc" != 0 ] && echo true)"
check "a backup changes nothing" "$(snapshot | cmp -s - "$tmp/before" && [ "$(objects)" = 2 ] && echo true)"

# Restore refuses an instance somebody uses.
"$restore" "$dir" >/dev/null 2>&1 && rc=0 || rc=$?
check "restore.sh refuses an instance with accounts and changes nothing" \
  "$([ "$rc" != 0 ] && snapshot | cmp -s - "$tmp/before" && echo true)"

empty_stack
snapshot >"$tmp/empty"
untouched() { snapshot | cmp -s - "$tmp/empty" && [ "$(objects)" = 0 ]; }

# A damaged or mismatched backup is refused before anything is written.
cp -R "$dir" "$tmp/damaged"
damaged=$(grep -rlF 'PDF-1.4 backup test a' "$tmp/damaged" | head -1)
[ -n "$damaged" ] && printf 'x' >>"$damaged"
"$restore" "$tmp/damaged" >/dev/null 2>&1 && rc=0 || rc=$?
check "restore.sh refuses a backup whose file bytes changed, and changes nothing" "$([ -n "$damaged" ] && [ "$rc" != 0 ] && untouched && echo true)"
sql "insert into supabase_migrations.schema_migrations (version) values ('29990101000000')"
"$restore" "$dir" >/dev/null 2>&1 && rc=0 || rc=$?
sql "delete from supabase_migrations.schema_migrations where version = '29990101000000'"
check "restore.sh refuses an instance with other migrations, and changes nothing" "$([ "$rc" != 0 ] && untouched && echo true)"

# Restore.
out=$("$restore" "$dir" 2>&1) && rc=0 || rc=$?
check "restore.sh exits 0" "$([ "$rc" = 0 ] && echo true)" "exit $rc: $out"
snapshot >"$tmp/after"
check "every row came back as it was" "$(cmp -s "$tmp/before" "$tmp/after" && echo true)" "$(diff "$tmp/before" "$tmp/after" | head -5)"
check "both files are back in Storage" "$([ "$(objects)" = 2 ] && echo true)"
same_file() { # same_file <file id> <body> <type>
  api -D "$tmp/head" -o "$tmp/got" "$(object_url "$1" authenticated/)"
  cmp -s "$tmp/got" "$2" && grep -qiE "^content-type: $3" "$tmp/head"
}
check "a restored PDF downloads with the same bytes and type" "$(same_file "$file_a" "$tmp/a" application/pdf && echo true)"
check "a restored text file downloads with the same bytes and type" "$(same_file "$file_b" "$tmp/b" text/plain && echo true)"
check "nobody is signed in after a restore" "$([ "$(sql 'select count(*) from auth.sessions')" = 0 ] && echo true)"
check "the account signs in with its old password" "$(signs_in && echo true)"
check "new rows don't collide with restored ones" \
  "$(sql "insert into private.file_uploads (user_id) values ('$user')" >/dev/null 2>&1 && echo true)"

exit "$fail"
