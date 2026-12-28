#!/usr/bin/env bash
# Backs up a Porchlet instance into a new folder: its rows and its stored files (audit #268,
# ADR 0068). Run by the operator, from their own shell; no part of the app calls this.
#
# Usage: DATABASE_URL=... SUPABASE_URL=... SUPABASE_SECRET_KEY=... scripts/ops/backup.sh <new folder>
#
# DATABASE_URL is the `postgres` role's direct or session-pooler connection string.
# - rows/<schema>.<table>.copy: every table in public and private, and the accounts (auth.users,
#   auth.identities, auth.mfa_factors), all read in one transaction, so they agree with each other.
#   Left out: sessions and one-time tokens (everybody signs in again after a restore) and
#   private.rate_limit_hits (IP addresses, kept for a day). In COPY's text format, not CSV: psql before
#   18 ends CSV data at a line that is only \. and a client's comment can hold one.
# - migrations.txt: the versions the database has applied. restore.sh wants the same ones.
# - tables.txt: each table and its columns, in the order of its rows file.
# - files/: every object of the `deliverables` bucket, with its type and SHA-256 in files/index.json.
# The rows are read first, so a file uploaded meanwhile is an extra object, not a row without bytes.
# The folder holds password hashes, authenticator secrets and clients' files: keep it encrypted.
# Reads only. Needs psql 13 or later and Node 22 or later. A non-zero exit means there is no usable
# backup: delete the folder and run it again.
set -euo pipefail

if [ "$#" -ne 1 ]; then echo "usage: $0 <new folder>" >&2; exit 2; fi
dir=$1
case $dir in -* | '') echo "backup: the folder must not start with '-'" >&2; exit 2 ;; esac
here=$(cd "$(dirname "$0")" && pwd)
: "${DATABASE_URL:?is not set}" "${SUPABASE_URL:?is not set}" "${SUPABASE_SECRET_KEY:?is not set}"
case $DATABASE_URL in -*) echo "backup: DATABASE_URL must not start with '-'" >&2; exit 2 ;; esac
export PGCONNECT_TIMEOUT=${PGCONNECT_TIMEOUT:-10}
query() { psql "$DATABASE_URL" -X -w -q -t -A -v ON_ERROR_STOP=1 -c "$1"; }

umask 077
mkdir "$dir" # fails when it exists: a backup never overwrites another
mkdir "$dir/rows"
dir=$(cd "$dir" && pwd)
case $dir in *"'"* | *"\\"*) echo "backup: the folder's path must not hold a quote or a backslash" >&2; exit 2 ;; esac

query "select version from supabase_migrations.schema_migrations order by version" >"$dir/migrations.txt"
[ -s "$dir/migrations.txt" ] || { echo "backup: this database has no migrations; is it the right one?" >&2; exit 1; }
# Generated columns are left out: a restore can't write them. The accounts come last.
query "select format('%I.%I', n.nspname, c.relname) || ' ' || string_agg(format('%I', a.attname), ',' order by a.attnum)
         from pg_class c join pg_namespace n on n.oid = c.relnamespace join pg_attribute a on a.attrelid = c.oid
        where c.relkind in ('r', 'p') and a.attnum > 0 and not a.attisdropped and a.attgenerated = ''
          and ((n.nspname in ('public', 'private') and (n.nspname, c.relname) <> ('private', 'rate_limit_hits'))
            or (n.nspname = 'auth' and c.relname in ('users', 'identities', 'mfa_factors')))
        group by n.nspname, c.relname order by n.nspname = 'auth', 1" >"$dir/tables.txt"

{
  echo "begin isolation level repeatable read read only;"
  while read -r table columns; do echo "\\copy $table ($columns) to '$dir/rows/$table.copy'"; done <"$dir/tables.txt"
  echo "commit;"
} | psql "$DATABASE_URL" -X -w -q -v ON_ERROR_STOP=1

# Names come from the database in one read: Storage's list pages by offset, so a file deleted meanwhile
# would push another one out of the list.
names() { query "select coalesce(json_agg(name order by name), '[]') from storage.objects where bucket_id = 'deliverables'"; }
names >"$dir/names.json"
node "$here/stored-files.mjs" save "$dir/files" "$dir/names.json"
# A file that was not there to download must have been deleted meanwhile.
names >"$dir/names.json"
node "$here/stored-files.mjs" gone "$dir/files" "$dir/names.json"
rm "$dir/names.json"
echo "backup: rows of $(wc -l <"$dir/tables.txt" | tr -d ' ') tables and the stored files are in $dir"
