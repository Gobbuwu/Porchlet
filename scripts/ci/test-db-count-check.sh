#!/usr/bin/env bash
# Self-test for db-count-check.sh: the pgTAP run's cross-check. It must fail a run that doesn't
# report PASS, one with no summary line, one that ran fewer files or tests than are on disk, and
# (with a database) one that leaves a table uncovered; with a database it must pass a run that
# matches. Failing cases look for the check's own message, so an unreachable database can't stand
# in for the failure they test. Run from the repository root.
set -euo pipefail

cd "$(git rev-parse --show-toplevel)"
script=scripts/ci/db-count-check.sh
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
fail=0
export DB_URL=${DB_URL:-postgresql://postgres:postgres@127.0.0.1:24322/postgres}
dead=postgresql://postgres:postgres@127.0.0.1:1/postgres

files=$(find supabase/tests/database -name '*.test.sql' | wc -l)
tests=$(cat supabase/tests/database/*.test.sql | grep -oE 'select plan\([0-9]+\)' | grep -oE '[0-9]+' | awk '{ n += $1 } END { print n }')

expect_fail() { # expect_fail <description> <log> <message that must appear> [db url]
  local out
  if out=$(DB_URL=${4:-$dead} "$script" "$2" 2>&1); then echo "FAIL $1: the check passed"; fail=1
  elif grep -qF -- "$3" <<<"$out"; then echo "ok   $1 fails"
  else echo "FAIL $1: failed without saying '$3'"; fail=1; fi
}

printf 'Files=%s, Tests=%s\nResult: FAIL\n' "$files" "$tests" >"$tmp/nopass.log"
expect_fail "a run that doesn't report PASS" "$tmp/nopass.log" "did not report 'Result: PASS'"
printf 'Result: PASS\n' >"$tmp/nosummary.log"
expect_fail "a run with no summary line" "$tmp/nosummary.log" "no 'Files=N, Tests=N' summary"
printf 'Files=%s, Tests=%s\nResult: PASS\n' "$((files - 1))" "$tests" >"$tmp/fewfiles.log"
expect_fail "a run of fewer files than are on disk" "$tmp/fewfiles.log" "files, $files on disk"
printf 'Files=%s, Tests=%s\nResult: PASS\n' "$files" "$((tests - 1))" >"$tmp/fewtests.log"
expect_fail "a run of fewer tests than the plans add up to" "$tmp/fewtests.log" "plan(N) total is $tests"

if psql "$DB_URL" -Xtc 'select 1' >/dev/null 2>&1; then
  printf 'Files=%s, Tests=%s\nResult: PASS\n' "$files" "$tests" >"$tmp/good.log"
  if "$script" "$tmp/good.log" >/dev/null 2>&1; then echo "ok   a run that matches passes"; else echo "FAIL a run that matches passes"; fail=1; fi
  psql "$DB_URL" -X -q -v ON_ERROR_STOP=1 -c 'create table public.zz_uncovered_selftest (id int)' >/dev/null
  expect_fail "a table no test covers" "$tmp/good.log" "zz_uncovered_selftest" "$DB_URL"
  psql "$DB_URL" -X -q -v ON_ERROR_STOP=1 -c 'drop table public.zz_uncovered_selftest' >/dev/null
else
  echo "note: no database at $DB_URL; the passing case and the uncovered-table case ran only in CI's database job"
fi

exit "$fail"
