# 0068. Backup and restore: two operator scripts

- Status: Accepted (2026-12-28, audit #268; spec #260 US8, D8).

## Context

`operations.md` told an operator to run `pg_dump` before an upgrade and said the dump holds no file bytes. Nobody had tried to restore one. Trying it showed why it isn't enough:

- `pg_dump` refuses a server newer than itself. Supabase runs Postgres 17 and Ubuntu 24.04 ships version 16.
- Files are in Storage, not in the database. Supabase's own backups don't hold them either ([Database Backups](https://supabase.com/docs/guides/platform/backups)).
- A whole-database dump holds Supabase's own `auth` and `storage` schemas, which a new project already has.

## Decision

1. `scripts/ops/backup.sh` writes a folder: the rows of `public` and `private` and the accounts (`auth.users`, `auth.identities`, `auth.mfa_factors`), one file per table in COPY's text format, read in one transaction with `psql`'s `\copy`; every object of `deliverables` with its type and SHA-256, by the names in `storage.objects`; and the migration versions.
2. `scripts/ops/restore.sh` puts that folder into a new project. The schema comes from the migrations, never from the backup, so it wants the same versions applied. It also wants no accounts, workspaces or files there, and checks every file's SHA-256, all before it writes. The rows go in as one transaction with `session_replication_role = replica`, which [Supabase's restore guide](https://supabase.com/docs/guides/platform/migrating-within-supabase/backup-restore) uses too; `postgres` may set it on a hosted project (checked on porchlet-test, 2026-12-28).
3. Sessions, one-time tokens and `private.rate_limit_hits` are left out. Everybody signs in again, so a restore can't bring back a session somebody ended.
4. `scripts/ci/backup-restore/test-backup-restore.sh` does a backup and a restore in CI and compares every row and byte.

## Options not taken

- **CSV**: psql before version 18 ends the data at a line that is only `\.`, even inside quotes, and a client's comment can hold one. The restore then refuses every row.
- **Storage's list of the bucket**: it pages by offset, so a file deleted during the backup can push another one out of the list, silently.
- **`supabase db dump`**: needs Docker on the operator's machine, and leaves the files to do by hand.
- **`supabase storage cp`**: guesses each file's type, and the bucket accepts only the types on Porchlet's list. Our object names have no extension to guess from.
- **A scheduled backup in the app**: needs a second store and its key in the app, which today can't reach the database as `postgres`.

## Consequences

- The folder holds password hashes, authenticator secrets and clients' files. Keeping it encrypted is the operator's job, and `operations.md` says so.
- A deleted account stays in older backups until they are deleted; the privacy notice has to give that period.
- The scripts name the three `auth` tables. If Supabase changes a column, a restore into a project with an older Auth version can stop on it; it then writes nothing.
