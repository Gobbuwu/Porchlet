#!/usr/bin/env bash
# Restores a folder made by backup.sh into a new, empty Porchlet instance (audit #268, ADR 0068).
# Run by the operator, from their own shell; no part of the app calls this.
#
# Usage: DATABASE_URL=... SUPABASE_URL=... SUPABASE_SECRET_KEY=... scripts/ops/restore.sh <folder>
#
# The three variables name the NEW project, with exactly the migrations of the backup applied and
# nobody signed up. Before writing it checks all of that, and every file's SHA-256; any mismatch
# stops it with nothing changed. The rows go in as one transaction, all or none, with triggers off
# (session_replication_role), as Supabase's own restore guide does. Then the files are uploaded.
# If the upload stops halfway, the rows are in: run it again with --files-only, which skips what is
# already there. Needs psql 13 or later and Node 22 or later.
set -euo pipefail

files_only=false
if [ "${1:-}" = --files-only ]; then files_only=true; shift; fi
if [ "$#" -ne 1 ]; then echo "usage: $0 [--files-only] <folder>" >&2; exit 2; fi
stop() { echo "restore: $1" >&2; exit 1; }
here=$(cd "$(dirname "$0")" && pwd)
: "${DATABASE_URL:?is not set}" "${SUPABASE_URL:?is not set}" "${SUPABASE_SECRET_KEY:?is not set}"
case $DATABASE_URL in -*) stop "DATABASE_URL must not start with '-'" ;; esac
dir=$(cd -- "$1" && pwd) || exit 1
case $dir in *"'"* | *"\\"*) stop "the folder's path must not hold a quote or a backslash" ;; esac
for f in migrations.txt tables.txt files/index.json; do [ -f "$dir/$f" ] || stop "$dir is not a complete backup: $f is missing"; done
export PGCONNECT_TIMEOUT=${PGCONNECT_TIMEOUT:-10}
query() { psql "$DATABASE_URL" -X -w -q -t -A -v ON_ERROR_STOP=1 -c "$1"; }

node "$here/stored-files.mjs" check "$dir/files"
if [ "$files_only" = false ]; then
  while read -r table columns; do
    [[ $table =~ ^(public|private|auth)\.[a-z_]+$ ]] || stop "tables.txt names something that is not a table: $table"
    [[ $columns =~ ^[a-z0-9_]+(,[a-z0-9_]+)*$ ]] || stop "tables.txt does not name the columns of $table"
    [ -f "$dir/rows/$table.copy" ] || stop "$dir is not a complete backup: rows/$table.copy is missing"
  done <"$dir/tables.txt"
  applied=$(query "select version from supabase_migrations.schema_migrations order by version")
  [ "$applied" = "$(cat "$dir/migrations.txt")" ] ||
    stop "the new project's migrations are not the backup's. Check out the Porchlet version the backup was made with, apply its migrations, restore, and upgrade after that."
  used=$(query "select (select count(*) from auth.users) + (select count(*) from public.workspaces)
                     + (select count(*) from storage.objects where bucket_id = 'deliverables')")
  [ "$used" = 0 ] || stop "this project already has accounts, workspaces or files. Restore into a new one."

  script=$(mktemp)
  trap 'rm -f "$script"' EXIT
  {
    echo "begin;"
    # Triggers and foreign keys rest: the rows were consistent when they were read.
    echo "set local session_replication_role = replica;"
    # Rows a migration made itself (the instance row) give way to the backup's.
    while read -r table _; do case $table in auth.*) ;; *) echo "delete from $table;" ;; esac; done <"$dir/tables.txt"
    while read -r table columns; do
      echo "\\copy $table ($columns) from '$dir/rows/$table.copy'"
    done <"$dir/tables.txt"
    # Identity counters go on after the highest restored id.
    cat <<'SQL'
select format('select setval(%L, coalesce(max(%I), 0) + 1, false) from %I.%I;',
              pg_get_serial_sequence(format('%I.%I', n.nspname, c.relname), a.attname), a.attname, n.nspname, c.relname)
  from pg_attribute a join pg_class c on c.oid = a.attrelid join pg_namespace n on n.oid = c.relnamespace
 where n.nspname in ('public', 'private') and c.relkind = 'r' and a.attidentity <> '' and not a.attisdropped
\gexec
commit;
SQL
  } >"$script"
  psql "$DATABASE_URL" -X -w -q -v ON_ERROR_STOP=1 -f "$script" >/dev/null
  rm -f "$script"
  echo "restore: the rows are in"
fi

there=$(mktemp)
trap 'rm -f "$there"' EXIT
query "select coalesce(json_agg(name), '[]') from storage.objects where bucket_id = 'deliverables'" >"$there"
node "$here/stored-files.mjs" restore "$dir/files" "$there"
missing=$(query "select count(*) from public.files f where f.state = 'stored' and not exists
                  (select 1 from storage.objects o where o.bucket_id = 'deliverables' and o.name = f.object_path)")
[ "$missing" = 0 ] || stop "everything in the backup is restored, but $missing file(s) in the rows have no bytes in it: they were deleted while the backup ran, or were already missing"
echo "restore: done"
