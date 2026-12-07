# Operations

Tasks an operator runs by hand against a Porchlet database. The operator is whoever holds the `postgres` role of the project (the instance owner). Nothing here runs from the app.

## Turn off a user's two-factor sign-in

Use this when a user has lost every device that holds their authenticator codes ([ADR 0050](adr/0050-totp-and-aal-rules.md), decision 7). Without it the user can't pass the `/mfa` challenge, and an owner can't act (AAL2 is required).

1. **Check who is asking, out of band, first** (ASVS 2.5.7). Do not rely on the email address alone, nor on a password reset: a reset link gives an AAL1 session only and never replaces the second factor, so an attacker who controls the mailbox could ask for this. Confirm by a channel the account's email does not control, such as a call or a video meeting with someone who knows the person, or a message from a contact you already trust. Write down who checked, how and when, in your own ops log or ticket (the script keeps no record).
2. Find the user's id (`auth.users.id`, a uuid), for example `select id from auth.users where email = '<their email>';`.
3. Run the script as `postgres` with `psql` 13 or later (the script reads `:{?user_id}`):

   ```sh
   psql "$DATABASE_URL" -v user_id=<uuid> -f scripts/ops/reset-2fa.sql
   ```

   It deletes every factor of that one user, verified or not, and prints how many it deleted (`factors_deleted`). A second run prints 0. It refuses to run without a uuid in `user_id`, and it touches no other user, no account, no password and no session.
4. If the device may have been stolen, not only lost, also end the user's sessions, because a session that already reached AAL2 keeps that level (and can refresh it) after the factor is gone: `delete from auth.sessions where user_id = '<uuid>';` (their refresh tokens go with it by cascade). The script does not do this itself, so a plain reset never signs anyone out.
5. Tell the user to sign in with their password and enrol a new factor at `/settings`.

The script is covered by `scripts/ci/reset-2fa/test-reset-2fa.sh`, which runs it on the local stack in CI.

## Upgrade

Use this when you move an instance that has users to a newer Porchlet. Migrations on `main` never change once shipped ([ADR 0047](adr/0047-migration-gate.md)), so an upgrade is: back up, see what is pending, apply it, deploy. The setup wizard is not part of an upgrade: it is locked after the first setup and never runs again.

1. **Back up the database first**, with the connection string of the project's `postgres` role (`$DATABASE_URL`). Use the direct connection or the session pooler, not the transaction pooler (port 6543):

   ```sh
   pg_dump "$DATABASE_URL" --file=porchlet-before-upgrade.sql
   ```

   The dump holds rows, not the bytes of uploaded files: those live in Storage and are not in it. Keep the dump until the upgrade has proved itself.
2. **List the pending migrations.** Check out the version you are upgrading to, then run the script with the repository's `supabase/migrations` folder and the same connection string:

   ```sh
   scripts/ops/pending-migrations.sh supabase/migrations "$DATABASE_URL"
   ```

   It reads the ledger (`supabase_migrations.schema_migrations`) and writes nothing. It prints one line per migration the database has not applied, oldest first: `<version>`, or `<version> data-change` when the file carries the `-- data-change:` marker. No output means nothing is pending. An error (a non-zero exit) is not "nothing pending": fix the connection and run it again. A database that has no migration ledger is an error too, so it is never mistaken for a new one; check you pointed at the right database.
3. **Read every `data-change` line.** Such a migration changes rows that already exist (ADR 0047). Open the file, read the ADR it names, and check the backup from step 1 is in place before going on.
4. **Apply them** with the Supabase CLI, which applies each pending migration once and in order, and records it in the ledger:

   ```sh
   npx supabase db push --dry-run --remote="$DATABASE_URL"   # lists what it would apply
   npx supabase db push --remote="$DATABASE_URL"
   ```

   (Written for the Supabase CLI this repository pins, 3.2.0, whose `db push --help` documents `--remote` with a project ref or a database URL; with a linked project, plain `--remote` works too. Not yet run against a hosted database: unverified.) If a pending version is older than the newest one already applied, the CLI refuses it unless you add `--include-all`.) Run the script from step 2 again: it must print nothing.
5. **Deploy the new app version after the migrations**, so the app never runs on a partial schema.

A free Supabase project that has been idle is paused and can't be reached: restore it in the Supabase dashboard before step 1.

The script is covered by `scripts/ci/pending-migrations/test-pending-migrations.sh`, which runs it on the local stack in CI.
