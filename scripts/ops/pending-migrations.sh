#!/usr/bin/env bash
# Lists the migrations in a directory that a database has not applied yet (issue #153, spec #147
# D10), so an operator sees what `supabase db push` is about to run and which of it changes
# existing rows (ADR 0047: a file with the marker `-- data-change:`).
#
# Usage: scripts/ops/pending-migrations.sh <migrations dir> <database URL>
#
# Prints one line per pending file, in version order: `<version>`, or `<version> data-change` when
# the file contains the marker (`--`, optional spaces, `data-change:`, as the migration gate reads
# it; a mention of that text in a string counts too, so it errs toward flagging). Prints nothing
# when nothing is pending, and exits 0 either way.
# A database it can't read is an error (non-zero exit), never an empty list: that includes one with
# no ledger, supabase_migrations.schema_migrations, which is not a fresh database to push to blindly.
# Read only: it runs one `select` on the ledger.
# A version is the digits before the first "_" in a `*.sql` file's name; other files are ignored,
# and so are ledger versions that no file has.
set -euo pipefail

if [ "$#" -ne 2 ]; then
  echo "usage: $0 <migrations dir> <database URL>" >&2
  exit 2
fi
dir=$1
url=$2
case $url in -*) echo "pending-migrations: the database URL must not start with '-'" >&2; exit 2 ;; esac
# Never prompt for a password and don't wait minutes for an unreachable host.
export PGCONNECT_TIMEOUT=${PGCONNECT_TIMEOUT:-10}
[ -d "$dir" ] || { echo "pending-migrations: $dir is not a directory" >&2; exit 2; }

# The ledger's versions, one per line. psql exits non-zero when it can't connect or the query fails
# (a missing ledger table included), and `set -e` carries that out of here.
applied=$(psql "$url" -X -w -q -t -A -v ON_ERROR_STOP=1 -c "select version from supabase_migrations.schema_migrations" | sed '/^$/d')

files=()
for f in "$dir"/*.sql; do
  [ -e "$f" ] || continue
  name=${f##*/}
  version=${name%%_*}
  case $version in '' | *[!0-9]*) continue ;; esac
  files+=("$version $f")
done
[ "${#files[@]}" -gt 0 ] || exit 0

while read -r version f; do
  # No pipe here: with pipefail, grep -q closing it early can fail a long ledger's printf.
  case $'\n'$applied$'\n' in *$'\n'"$version"$'\n'*) continue ;; esac
  if grep -Eq -- '--[[:space:]]*data-change:' "$f"; then echo "$version data-change"; else echo "$version"; fi
done < <(printf '%s\n' "${files[@]}" | awk '{ print length($1), $0 }' | sort -k1,1n -k2,2 | cut -d' ' -f2-)
