#!/usr/bin/env bash
# Locked test (ADR 0049) for issue #113, spec #104 D7 and T5/T7, ADR 0050 decision on lost devices:
# scripts/ops/reset-2fa.sql, run with psql as `psql -v user_id=<uuid> -f scripts/ops/reset-2fa.sql`
# by an operator after checking identity out of band. It must delete the auth.mfa_factors rows of
# that one user (verified and unverified, every factor type) and print how many, and nothing else:
# not another user's factors, not any user. Run from anywhere; needs psql and the local stack's
# database (npx supabase db start). Like the other gate self-tests it fails (never skips) when the
# script or the database is missing, so it can't pass by not running.
# The target has 3 factors and the bystander 2, so the printed count can't be taken for the other's.
set -euo pipefail

cd "$(git rev-parse --show-toplevel)"
script=scripts/ops/reset-2fa.sql
db=${DB_URL:-postgresql://postgres:postgres@127.0.0.1:24322/postgres}
target=00000000-0000-4000-a000-000000011301
other=00000000-0000-4000-a000-000000011302
nobody=00000000-0000-4000-a000-0000000113ff
fail=0

sql() { psql "$db" -X -tA -v ON_ERROR_STOP=1 -c "$1"; }
check() { # check <description> <true|false> [detail]
  if [ "$2" = true ]; then echo "ok   $1"; else echo "FAIL $1${3:+ ($3)}"; fail=1; fi
}

[ -f "$script" ] || { echo "FAIL $script does not exist"; exit 1; }
sql 'select 1' >/dev/null || { echo "FAIL no database at the local stack's port; run npx supabase db start"; exit 1; }

cleanup() { sql "delete from auth.users where id in ('$target', '$other')" >/dev/null || true; }
trap cleanup EXIT
cleanup

# T has a verified TOTP factor, a second (backup) one and one never verified; B has two verified.
sql "insert into auth.users (id, email, email_confirmed_at) values
       ('$target', 'reset-2fa-target@example.test', now()), ('$other', 'reset-2fa-other@example.test', now());
     insert into auth.mfa_factors (id, user_id, friendly_name, factor_type, status, created_at, updated_at) values
       (gen_random_uuid(), '$target', 'phone', 'totp', 'verified', now(), now()),
       (gen_random_uuid(), '$target', 'backup', 'totp', 'verified', now(), now()),
       (gen_random_uuid(), '$target', 'pending', 'totp', 'unverified', now(), now()),
       (gen_random_uuid(), '$other', 'phone', 'totp', 'verified', now(), now()),
       (gen_random_uuid(), '$other', 'backup', 'totp', 'verified', now(), now());" >/dev/null
factors() { sql "select count(*) from auth.mfa_factors where user_id = '$1'"; }
all_factors() { sql "select count(*) from auth.mfa_factors"; }
check "the fixture has 3 factors for the target and 2 for the other user" \
  "$([ "$(factors "$target")" = 3 ] && [ "$(factors "$other")" = 2 ] && echo true)"

# A missing, malformed or unknown user id deletes nothing.
before=$(all_factors)
out=$(psql "$db" -X -tA -v ON_ERROR_STOP=1 -f "$script" 2>&1) && rc=0 || rc=$?
check "no user_id: no factor of any user is deleted" "$([ "$(all_factors)" = "$before" ] && echo true)" "exit $rc: $out"
out=$(psql "$db" -X -tA -v ON_ERROR_STOP=1 -v user_id=not-a-uuid -f "$script" 2>&1) && rc=0 || rc=$?
check "a user_id that is not a uuid: no factor of any user is deleted" "$([ "$(all_factors)" = "$before" ] && echo true)" "exit $rc: $out"
out=$(psql "$db" -X -tA -v ON_ERROR_STOP=1 -v user_id="$nobody" -f "$script" 2>&1) && rc=0 || rc=$?
check "a user_id nobody has: it succeeds, prints 0 and deletes nothing" \
  "$([ "$rc" = 0 ] && [ "$(all_factors)" = "$before" ] && grep -Eq '(^|[^0-9])0([^0-9]|$)' <<<"${out//"$nobody"/}" && echo true)" "exit $rc: $out"

# The real run: the target's 3 factors go, the other's 2 stay, and the output says 3.
out=$(psql "$db" -X -tA -v ON_ERROR_STOP=1 -v user_id="$target" -f "$script" 2>&1) && rc=0 || rc=$?
check "the script runs without error" "$([ "$rc" = 0 ] && echo true)" "exit $rc: $out"
check "the target has no factor left, verified or not" "$([ "$(factors "$target")" = 0 ] && echo true)"
check "the other user's 2 factors are untouched" "$([ "$(factors "$other")" = 2 ] && echo true)"
check "no other user's factor was deleted" "$([ "$(all_factors)" = "$((before - 3))" ] && echo true)" "before $before, after $(all_factors)"
shown=${out//"$target"/}
check "it prints the count, 3, and not the other user's 2" \
  "$(grep -Eq '(^|[^0-9])3([^0-9]|$)' <<<"$shown" && ! grep -Eq '(^|[^0-9])2([^0-9]|$)' <<<"$shown" && echo true)" "output: $out"
check "both accounts still exist (their factors are gone, not the accounts)" \
  "$([ "$(sql "select count(*) from auth.users where id in ('$target', '$other')")" = 2 ] && echo true)"

# Run again for the same user: nothing left to delete, no error, prints 0.
out=$(psql "$db" -X -tA -v ON_ERROR_STOP=1 -v user_id="$target" -f "$script" 2>&1) && rc=0 || rc=$?
check "a second run succeeds, prints 0 and leaves the other user's factors" \
  "$([ "$rc" = 0 ] && [ "$(factors "$other")" = 2 ] && grep -Eq '(^|[^0-9])0([^0-9]|$)' <<<"${out//"$target"/}" && echo true)" "exit $rc: $out"

exit "$fail"
