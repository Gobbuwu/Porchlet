#!/usr/bin/env bash
# Fails if a migration holds any character outside ASCII. Invisible characters (bidi controls, line
# and paragraph separators, zero-width characters) in SQL are hard to review, and the Supabase SQL
# Editor flags or strips some of them, which would change a pasted rollout. Write such characters
# as escapes instead (\uXXXX or \UXXXXXXXX in a regex, U&'\XXXX' or E'\uXXXX' in a string).
set -euo pipefail
status=0
for f in supabase/migrations/*.sql; do
  if LC_ALL=C grep -nP '[^\x00-\x7F]' "$f" >/dev/null; then
    echo "non-ASCII characters in $f, lines: $(LC_ALL=C grep -nP '[^\x00-\x7F]' "$f" | cut -d: -f1 | paste -sd, -)"
    status=1
  fi
done
[ "$status" -eq 0 ] && echo "migrations: ASCII only ($(ls supabase/migrations/*.sql | wc -l) files)"
exit "$status"
