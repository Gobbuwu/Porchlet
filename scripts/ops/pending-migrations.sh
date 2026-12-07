#!/usr/bin/env bash
# Lists the migrations in a directory that a database has not applied yet (issue #153, spec #147
# D10), so an operator sees what `supabase db push` is about to run and which of it changes
# existing rows (ADR 0047: a file with the marker `-- data-change:`).
#
# Usage: scripts/ops/pending-migrations.sh <migrations dir> <database URL>
#
# Prints one line per pending file, in version order: `<version>`, or `<version> data-change` when
# the file contains the marker. Prints nothing when nothing is pending, and exits 0 either way.
# A database it can't read is an error (non-zero exit), never an empty list. Read only: it runs
# one `select` on the Supabase CLI's ledger, supabase_migrations.schema_migrations. A database
# where the CLI never applied a migration has no ledger yet; then every file is pending.
# A version is the digits before the first "_" in a `*.sql` file's name; other files are ignored,
# and so are ledger versions that no file has.
set -euo pipefail

if [ "$#" -ne 2 ]; then
  echo "usage: $0 <migrations dir> <database URL>" >&2
  exit 2
fi
dir=$1
url=$2
[ -d "$dir" ] || { echo "pending-migrations: $dir is not a directory" >&2; exit 2; }

# One round trip: nothing when the ledger table doesn't exist, else its versions. psql exits
# non-zero when it can't connect or the query fails, and `set -e` carries that out of here.
applied=$(psql "$url" -X -q -t -A -v ON_ERROR_STOP=1 -c "
  select case when to_regclass('supabase_migrations.schema_migrations') is null
    then null
    else (select coalesce(string_agg(version, E'\n'), '') from supabase_migrations.schema_migrations)
  end" | sed '/^$/d')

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
  if printf '%s\n' "$applied" | grep -Fxq -- "$version"; then continue; fi
  if grep -Fq -- '-- data-change:' "$f"; then echo "$version data-change"; else echo "$version"; fi
done < <(printf '%s\n' "${files[@]}" | sort -n -k1,1)
