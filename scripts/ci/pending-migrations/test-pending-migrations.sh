#!/usr/bin/env bash
# Locked test (ADR 0049) for issue #153, spec #147 US9 and D10, ADR 0047 (the `-- data-change:`
# marker): scripts/ops/pending-migrations.sh <migrations dir> <database URL> reads the versions in
# supabase_migrations.schema_migrations and prints, in version order, one line per migration file
# whose version (the digits before the first "_" in its name) is not there: the bare version, or
# "<version> data-change" when the file contains the marker line `-- data-change:`. It prints
# nothing else, writes nothing to the database, and exits 0 whether or not anything is pending.
# Run from anywhere; needs psql and the local stack's database (npx supabase db start). Like the
# other gate self-tests it fails (never skips) when the script or the database is missing.
# It builds a throwaway database with its own ledger, so the stack's own ledger is only read (the
# last check, which runs the script on this repository's migrations).
set -euo pipefail

cd "$(git rev-parse --show-toplevel)"
script=scripts/ops/pending-migrations.sh
base=${DB_URL:-postgresql://postgres:postgres@127.0.0.1:24322}
scratch="pm_test_$$"
dir=$(mktemp -d)
fail=0

check() { # check <description> <true|false> [detail]
  if [ "$2" = true ]; then echo "ok   $1"; else echo "FAIL $1${3:+ ($3)}"; fail=1; fi
}

[ -f "$script" ] || { echo "FAIL $script does not exist"; exit 1; }
psql "$base/postgres" -X -tA -c 'select 1' >/dev/null || { echo "FAIL no database at the local stack's port; run npx supabase db start"; exit 1; }

# shellcheck disable=SC2317,SC2329 # runs through the EXIT trap
cleanup() {
  psql "$base/postgres" -X -q -c "drop database if exists $scratch" >/dev/null 2>&1 || true
  rm -rf "$dir"
}
trap cleanup EXIT
psql "$base/postgres" -X -q -v ON_ERROR_STOP=1 -c "create database $scratch"
db="$base/$scratch"
sql() { psql "$db" -X -tA -v ON_ERROR_STOP=1 -c "$1"; }

# The ledger has the same shape as the Supabase CLI's. Applied: 1 and 4 (4 has the marker), and one
# version no file has (0), which must not show up.
sql "create schema supabase_migrations;
     create table supabase_migrations.schema_migrations (version text primary key, statements text[], name text);
     insert into supabase_migrations.schema_migrations (version, name) values
       ('20300101000000', 'ledger_only'), ('20300101000001', 'first'), ('20300101000004', 'fourth');" >/dev/null

# Files: 2, 3 (marker), 5 (decoys that are not the marker) and 6 (marker in the middle of the file
# and after code) are pending; 1 and 4 (marker) are applied; README and a non-sql file are no
# migrations. Created in an order other than their versions.
printf 'create table public.t6 (id int);\n-- data-change: ADR 0047 backfill the rows\nupdate public.t6 set id = 1;\n' >"$dir/20300101000006_sixth.sql"
printf 'create table public.t1 (id int);\n' >"$dir/20300101000001_first.sql"
printf -- '-- data-change: ADR 0047 move the rows\nupdate public.t set a = 1;\n' >"$dir/20300101000004_fourth.sql"
printf -- '-- this change is not a data change, and data-change: without the dashes is not a marker\ncreate table public.t5 (id int);\n' >"$dir/20300101000005_fifth.sql"
printf -- '-- data-change: ADR 0047 fix the names\nupdate public.t set b = 2;\n' >"$dir/20300101000003_third.sql"
printf 'create table public.t2 (id int);\n' >"$dir/20300101000002_second.sql"
printf 'not a migration\n' >"$dir/README.md"
printf 'select 1;\n' >"$dir/notes.txt"

want=$'20300101000002\n20300101000003 data-change\n20300101000005\n20300101000006 data-change'
out=$("$script" "$dir" "$db" 2>"$dir/stderr") && rc=0 || rc=$?
check "it exits 0 with migrations pending" "$([ "$rc" = 0 ] && echo true)" "exit $rc"
check "it prints the pending versions in order, marking only files with '-- data-change:'" \
  "$([ "$out" = "$want" ] && echo true)" "got: $(printf '%s' "$out" | tr '\n' '|')"
check "it prints nothing on stderr" "$([ ! -s "$dir/stderr" ] && echo true)" "$(cat "$dir/stderr")"
check "the ledger is unchanged (read only)" \
  "$([ "$(sql 'select count(*) from supabase_migrations.schema_migrations')" = 3 ] && echo true)"

# After the ledger has the pending ones too, nothing is pending: no output, exit 0.
sql "insert into supabase_migrations.schema_migrations (version) values
       ('20300101000002'), ('20300101000003'), ('20300101000005'), ('20300101000006');" >/dev/null
out=$("$script" "$dir" "$db" 2>&1) && rc=0 || rc=$?
check "with nothing pending it exits 0 and prints nothing" "$([ "$rc" = 0 ] && [ -z "$out" ] && echo true)" "exit $rc: $out"

# The local stack's ledger holds every migration this repository ships (supabase start applied them).
out=$("$script" supabase/migrations "$base/postgres" 2>&1) && rc=0 || rc=$?
check "on the local stack, none of this repository's migrations is pending" "$([ "$rc" = 0 ] && [ -z "$out" ] && echo true)" "exit $rc: $out"

# A database it can't reach is an error (non-zero), not an empty list that reads as "nothing pending".
out=$("$script" "$dir" "postgresql://postgres:postgres@127.0.0.1:1/postgres" 2>&1) && rc=0 || rc=$?
check "an unreachable database fails (non-zero exit), never a clean empty list" "$([ "$rc" != 0 ] && echo true)" "exit $rc: $out"

exit "$fail"
