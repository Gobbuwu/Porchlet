#!/usr/bin/env bash
# Self-test for db-race-check.sh (the two-session race checks and the race matrix, ADR 0044): the
# script needs the database, and without one it must fail rather than print nothing and pass
# (bug class 11: scripts that failed open). It must also be valid bash. The checks themselves run
# against the real database in CI's database job.
set -euo pipefail

script=$(cd "$(dirname "$0")" && pwd)/db-race-check.sh
fail=0

if bash -n "$script"; then echo "ok   the script parses"; else echo "FAIL the script has a syntax error"; fail=1; fi

if out=$(DB_URL=postgresql://postgres:postgres@127.0.0.1:1/postgres "$script" 2>&1); then
  echo "FAIL with no database the script passed"; fail=1
elif grep -q "FAIL: no output" <<<"$out"; then
  echo "FAIL with no database the script failed for the wrong reason"; fail=1
else
  echo "ok   with no database the script fails and doesn't pass silently"
fi

exit "$fail"
