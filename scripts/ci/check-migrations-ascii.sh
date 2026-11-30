#!/usr/bin/env bash
# Fails if a migration holds any character outside ASCII. Invisible characters (bidi controls, line
# and paragraph separators, zero-width characters) in SQL are hard to review, and the Supabase SQL
# Editor flags or strips some of them, which would change a pasted rollout. Write such characters
# as escapes instead (\uXXXX or \UXXXXXXXX in a regex, U&'\XXXX' or E'\uXXXX' in a string).
set -euo pipefail
shopt -s nullglob
files=(supabase/migrations/*.sql)
[ "${#files[@]}" -gt 0 ] || { echo "FAIL: no migrations found (run from the repo root)"; exit 1; }
status=0
for f in "${files[@]}"; do
  # grep exits 0 on a match, 1 on none, 2 on a read error; a read error must fail, not pass.
  # A byte range in the C locale, not grep -P, which BSD and macOS grep lack.
  rc=0; lines=$(LC_ALL=C grep -n $'[\x80-\xff]' "$f" | cut -d: -f1 | paste -sd, -) || rc=$?
  if [ "$rc" -ne 0 ] && [ "$rc" -ne 1 ]; then echo "FAIL: can't read $f"; exit 1; fi
  if [ -n "$lines" ]; then echo "non-ASCII characters in $f, lines: $lines"; status=1; fi
done
[ "$status" -eq 0 ] && echo "migrations: ASCII only (${#files[@]} files)"
exit "$status"
