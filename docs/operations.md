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

## Find and remove stored objects that no file row points to

Use this now and then (say, after an outage during uploads) to see whether bytes are left in the private `deliverables` bucket that nobody can read ([ADR 0057](adr/0057-orphan-objects-script.md), [ADR 0036](adr/0036-server-only-storage.md) invariant I4). Such an object can arise only when a store lands more than 15 minutes after the app wrote its `files` row, and the row was cleaned up in between. It costs storage and counts against no quota.

The script runs from your own shell, never from the app. It needs Node 22 or later, the project URL and the project's **secret key** (Supabase dashboard, Project Settings, API Keys). Keep the key out of shell history and files: type it into the session, don't commit it.

```sh
export SUPABASE_URL=https://<project-ref>.supabase.co
read -rs SUPABASE_SECRET_KEY && export SUPABASE_SECRET_KEY   # paste the key, press Enter
node scripts/ops/orphan-objects.mjs                 # dry run: lists, removes nothing
node scripts/ops/orphan-objects.mjs --delete        # removes exactly what the dry run lists
```

- A **candidate** is an object in `deliverables` created more than 24 hours ago whose name matches no `files.object_path`, whatever state the row is in. `--min-age-hours N` changes the 24 (N is at least 1). An object with a row, or a younger one, is never listed or removed.
- **Dry run is the default.** Run it first and read the list. Stdout holds only the object names, one per line (those listed, or with `--delete` those removed); a summary goes to stderr. Run `--delete` right after the dry run and compare: a second `--delete` run prints nothing.
- The script reads each candidate's `files` row through the REST API before it removes anything, and stops without removing anything if it can't read an answer (a wrong key, an unreachable project, a non-zero exit). Once removing has started, an object that fails to go is named on stderr, the rest are still tried, and the exit is non-zero; run the dry run again to see what is left. An object that is already gone is skipped.
- Removal goes through the Storage API. A SQL `delete` on `storage.objects` is refused on the local stack (`Direct deletion from storage tables is not allowed. Use the Storage API instead.`, measured) and would not remove the bytes in any case.
- The secret key bypasses row-level security. The script uses it only to list the bucket, read the `object_path` column of `files`, and delete the candidates. It sends the key only to an `https:` URL (or `http:` on localhost).

The script is covered by `scripts/ci/orphan-objects/test-orphan-objects.sh`, which runs it on the local stack in CI.

## When Supabase is paused or unreachable, and the health URL

Supabase pauses a free-plan project after a period of inactivity (check the current rule in the Supabase docs; it is theirs to change). While the project is paused, or during any outage, the app can't reach it. A visitor then sees "This service is unavailable right now. Try again in a few minutes." with status 503 and `Retry-After: 300` instead of a generic error ([ADR 0058](adr/0058-unavailable-page-and-health.md)). The page says nothing about the cause; the cause is in the server log, as a line starting `supabase unavailable:` with the error's name and status.

- **Restore a paused project** in the Supabase dashboard (Restore project). The app needs no change and no restart.
- **Watch it** with any uptime monitor that can poll a URL: `GET https://<your site>/api/health` answers `200` with exactly `{"status":"ok"}` when the app reaches Supabase, and `503` with exactly `{"status":"unavailable"}` when it doesn't. The URL needs no login, sets no cookie, is never cached, and returns nothing else. Porchlet doesn't rate limit it (your host's limits apply).
- **What counts as unreachable**: a network error or timeout (5 seconds for the health check), or an answer with status 500 or higher. The health URL answers `ok` only when PostgREST itself answers its check call, so a wrong key or a gateway error page counts as unavailable too. What Supabase answers for a paused project is not yet recorded (spec #147 V4): until it is, treat a monitor alert as "unreachable or paused" and check the dashboard.
- Keep-alive pings to stop the pause are out of scope.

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

## Set up a new instance with the setup wizard

A new instance is set up once, at `/setup` ([ADR 0056](adr/0056-setup-wizard.md)): Check, Configure, then Claim. The wizard needs a Supabase **access token** that you paste into each form. It is used for that one request and never stored or logged.

- **Create the token** at `supabase.com/dashboard/account/tokens`. A token scoped to this one project is best. A scoped token must have these permissions (Supabase's access-token documentation lists them for the "Update auth service config" endpoint, footnote 3): **Project Settings** read and write, **Auth Config** read and write, and **Database** read and write. A token that lacks one is accepted at first (Check can read the project) and then refused by Supabase with a 401 or 403. The page then says `token-permission` and tells you to create a token with these three permissions; the server log has one line with the status and the API's error code, never the token.
- **SMTP must be a working server.** Configure asks for all six SMTP fields and Porchlet does not use Supabase's shared mailer. Sign-up sends a confirmation email through that server. If the host is unreachable (wrong host or port, or a firewall), Supabase Auth answers 500 on sign-up, and the visitor sees "Something went wrong". Check the host, port, user and password with your mail provider before you run Configure, and try a sign-up before you claim the admin account.
- **Sign-up before Configure** shows a message that points you to `/setup`: until Configure has stored the rate-limit key's hash, sign-up cannot work.
