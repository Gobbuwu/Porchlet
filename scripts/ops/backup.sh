#!/usr/bin/env bash
# Backs up a Porchlet instance into a new folder: its rows and its stored files (audit #268,
# ADR 0068). Run by the operator, from their own shell; no part of the app calls this.
#
# Usage: DATABASE_URL=... SUPABASE_URL=... SUPABASE_SECRET_KEY=... scripts/ops/backup.sh <new folder>
#
# DATABASE_URL is the `postgres` role's direct or session-pooler connection string.
# - rows/<schema>.<table>.csv: every table in public and private, and the accounts (auth.users,
#   auth.identities, auth.mfa_factors), all read in one transaction, so they agree with each other.
#   Left out: sessions and one-time tokens (everybody signs in again after a restore) and
#   private.rate_limit_hits (IP addresses, kept for a day).
# - migrations.txt: the versions the database has applied. restore.sh wants the same ones.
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
query "select format('%I.%I', schemaname, tablename) from pg_tables
        where schemaname in ('public', 'private') and (schemaname, tablename) <> ('private', 'rate_limit_hits')
        order by 1" >"$dir/tables.txt"
printf 'auth.users\nauth.identities\nauth.mfa_factors\n' >>"$dir/tables.txt"

# COPY leaves generated columns out, so each file holds exactly the columns a restore can write.
{
  echo "begin isolation level repeatable read read only;"
  while read -r table; do echo "\\copy $table to '$dir/rows/$table.csv' with (format csv, header)"; done <"$dir/tables.txt"
  echo "commit;"
} | psql "$DATABASE_URL" -X -w -q -v ON_ERROR_STOP=1

node "$here/stored-files.mjs" save "$dir/files"
echo "backup: rows of $(wc -l <"$dir/tables.txt" | tr -d ' ') tables and the stored files are in $dir"
