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

Use the script, not Supabase's admin API: the database refuses to remove a confirmed authenticator there ([ADR 0072](adr/0072-recorded-identity-checks.md)).

The script is covered by `scripts/ci/reset-2fa/test-reset-2fa.sh`, which runs it on the local stack in CI.

## End sessions

Run these as `postgres` (the dashboard's SQL editor or `psql`). A session stops at once: its browser is sent to `/login` on the next page ([ADR 0069](adr/0069-account-sessions.md)). People can end their own other sessions on `/settings`.

- One user's sessions, for example after a report of a lost laptop: `delete from auth.sessions where user_id = '<uuid>';`
- Everybody's, for example after an incident: `delete from auth.sessions;`

Neither changes a password or an authenticator.

## Change a setting after Claim

The setup wizard answers 404 once Claim has run ([ADR 0056](adr/0056-setup-wizard.md)), so Configure can't be run again. Change the value in the Supabase dashboard's Authentication settings instead (site URL, redirect URLs, SMTP server, email limit, templates), and keep the values in [settings.md](settings.md) for everything you don't mean to change. If you change `SITE_URL` on your host, change Auth's site URL and redirect URL to match (`<SITE_URL>` and `<SITE_URL>/**`), then redeploy.

## Replace the rate-limit key

Use this when `RATE_LIMIT_KEY` is lost or may have leaked, after Claim. The database holds only the key's SHA-256. From step 2 until the redeploy in step 3 is live, sign-in, sign-up and the other limited forms refuse every attempt, and so do changes to authenticators, sessions and accounts on the settings page; people already signed in are not signed out.

1. Make a new key and its hash on your computer, and save the key in your password manager:

   ```sh
   key=$(openssl rand -base64 48 | tr -d '\n'); printf '%s\n' "$key"
   printf '%s' "$key" | openssl dgst -sha256
   ```

2. In the Supabase dashboard's SQL editor, or with `psql` as `postgres`, store the hash (64 hex characters; never paste the key itself). It must report one row updated:

   ```sql
   update private.rate_limit_key set key_hash = decode('<the 64 hex characters>', 'hex');
   ```

3. Set `RATE_LIMIT_KEY` to the new key on your host and redeploy, then check that you can sign in.

## If a secret leaks or an account is taken over

Find and close the leak first, or the new secret leaks the same way. Then, for what leaked:

- **The Supabase secret key** (`SUPABASE_SECRET_KEY`; it bypasses Row Level Security): create a new secret key in the dashboard, set it on your host, redeploy, check that an invitation and a file download work, then delete the old key. If someone is using the old key now, delete it first and accept the outage. Steps and warnings: [Supabase, Rotate a leaked or compromised API key](https://supabase.com/docs/guides/security/rotate-leaked-api-keys).
- **The rate-limit key**: "Replace the rate-limit key" above.
- **The SMTP password**: replace it at your provider, then in the dashboard ("Change a setting after Claim").
- **A user's account or device**: end that user's sessions, as `postgres`, with `delete from auth.sessions where user_id = '<uuid>';`. For everyone at once: `delete from auth.sessions;`. Porchlet and its database refuse an ended session at once, even while its access token has not expired ([ADR 0069](adr/0069-account-sessions.md)). Then have the user set a new password at once through "Forgot your password?".
  If their authenticator was taken, or someone added one of their own, follow "Turn off a user's two-factor sign-in" **first**, then end the sessions, then the new password: while a factor is on, the reset link also asks for its code, which the user can't give. They turn two-factor sign-in on again in `/settings` after that.

Write down what happened and when, and keep the host's and Supabase's logs before they expire. If personal data may have been exposed, data-protection law can set a short deadline for telling people and the regulator; that is the operator's duty ([privacy policy template](legal/privacy-policy-template.md)). A weakness in Porchlet itself goes to the private channel in [SECURITY.md](../SECURITY.md).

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
- The secret key bypasses row-level security. The script uses it only to list the bucket, read the `object_path` column of `files`, and delete the candidates. `service_role` is granted that one column and nothing else on `files` ([ADR 0063](adr/0063-service-role-grants-explicit.md)); it has no other right on any Porchlet table ([ADR 0067](adr/0067-service-role-default-privileges.md)), so use SQL, not the secret key, to look at rows. It sends the key only to an `https:` URL (or `http:` on localhost).

The script is covered by `scripts/ci/orphan-objects/test-orphan-objects.sh`, which runs it on the local stack in CI.

## When Supabase is paused or unreachable, and the health URL

Supabase pauses a free-plan project after a period of inactivity (check the current rule in the Supabase docs; it is theirs to change). While the project is paused, or during any outage, the app can't reach it. A visitor then sees "This service is unavailable right now. Try again in a few minutes." with status 503 and `Retry-After: 300` instead of a generic error ([ADR 0058](adr/0058-unavailable-page-and-health.md)). The page says nothing about the cause; the cause is in the server log, as a line starting `supabase unavailable:` with the error's name and status.

- **Restore a paused project** in the Supabase dashboard (Restore project). The app needs no change and no restart.
- **Watch it** with any uptime monitor that can poll a URL: `GET https://<your site>/api/health` answers `200` with exactly `{"status":"ok"}` when the app reaches Supabase, and `503` with exactly `{"status":"unavailable"}` when it doesn't. The URL needs no login, sets no cookie, is never cached, and returns nothing else. Porchlet doesn't rate limit it (your host's limits apply).
- **What counts as unreachable**: a network error or timeout (5 seconds for the health check), or an answer with status 500 or higher. The health URL answers `ok` only when PostgREST itself answers its check call, so a wrong key or a gateway error page counts as unavailable too. A paused hosted project's host name stops resolving, so every call is a network error (measured, [M6.md](milestones/M6.md), #206): the health URL answers `503`, pages that need the database show the message above, `/` and `/login` still open, and signing in says "Something went wrong. Try again.". An alert can't tell a pause from an outage, so check the dashboard.
- Keep-alive pings to stop the pause are out of scope.

## Logs

| Layer | What it records | Where it is kept, and for how long | Who reads it |
|---|---|---|---|
| The app's security log ([ADR 0070](adr/0070-security-log.md)) | One JSON line per event, `"type":"security"`: sign-up, sign-in, sign-out, second factor, password checks and changes, emailed links, authenticators added or removed, ended sessions, account deletion, refused workspace actions and downloads, setup. Fields: `time` (UTC), `event`, `outcome`, `reason`, `user`, `account` (a hash of the address), `action` | The host's runtime log. Vercel: 1 hour on Hobby, 1 day on Pro ([docs](https://vercel.com/docs/logs/runtime)). Netlify: at least 24 hours, and 7 days on some plans ([docs](https://docs.netlify.com/build/functions/logs/)) | People with access to the host's project |
| The app's error lines | What failed and the error's code | Same | Same |
| The host's request log | Time, path and its query, status, browser name, address | The host's own rules | Same |
| Supabase | API, database and Auth logs, and Auth's audit log. The address it records for sign-ins is the app server's | 1 day on Free, 7 days on Pro ([pricing](https://supabase.com/pricing)). If the project also writes the audit log to the database (Authentication > Audit Logs), those rows stay until you delete them, deleted accounts' email addresses included | People with access to the Supabase project |

- **Find one account's lines:** search for its id, or for the hash of its address: `printf %s 'name@example.com' | sha256sum | cut -c1-32` (address in lower case).
- **Signs of an attack:** many `sign-in` failures with one `account` (guessing one password) or with many (trying a leaked list), `too-many-attempts` as the reason, or `not-allowed` again and again for one `user`.
- **Keep them longer or apart from the app:** a log drain sends them to another service, if your host's plan has one. Do that if you need to investigate events from more than a day ago. The clocks are the hosts' own; Porchlet sets none.

## Design scale

Porchlet is built for one freelancer and their clients: tens of people, not thousands. It keeps no
state in the app process (sessions are cookies, limits and data are in Postgres, files in Supabase
Storage), so more app instances need no change. The ceiling is the plan you host on: Supabase's
connection and Auth limits and the Vercel plan's function limits. There is no cache, queue or worker
by design, since pages are per-user and nothing is processed in the background. A local smoke test
(`scripts/dev/load`, results in `docs/milestones/M6.md`) found no errors up to 500 virtual users on a
4-core machine, with latency growing past 100. Run your own check if you expect more traffic.

## Back up and restore

Supabase's own backups depend on your plan and don't hold the uploaded files ([Supabase docs](https://supabase.com/docs/guides/platform/backups)). These two scripts copy everything Porchlet needs, rows and files, and put it back ([ADR 0068](adr/0068-backup-and-restore.md)). They need `psql` 13 or later and Node 22 or later.

### Back up

```sh
export SUPABASE_URL=https://<project-ref>.supabase.co
read -rs DATABASE_URL && export DATABASE_URL                 # the postgres role's connection string
read -rs SUPABASE_SECRET_KEY && export SUPABASE_SECRET_KEY   # paste the secret key, press Enter
scripts/ops/backup.sh porchlet-$(date +%F)                   # a new folder; it never overwrites one
```

Use the direct connection or the session pooler, not the transaction pooler (port 6543).

- **How often:** as often as you can bear to lose. Once a week, and before each upgrade, is a fair start for one freelancer.
- **Keep it safe.** The folder holds password hashes, authenticator secrets and your clients' files. Only your user can read it; store it on an encrypted disk or encrypt it before you copy it anywhere.
- **Delete old ones.** A person who deleted their account is still in older backups. Your privacy notice must give the period you keep them ([template](legal/privacy-policy-template.md)).
- Write down which Porchlet version you ran. A restore needs the same migrations.
- Keep the app's `RATE_LIMIT_KEY` somewhere safe as well. It isn't in the backup.
- Not in the backup: sessions and email links (everybody signs in again), sign-in counters, and the project's Auth settings.
- A non-zero exit means there is no usable backup. Delete the folder and run it again.

### Restore into a new project

1. Create a Supabase project and apply the migrations of the version you wrote down ([setup.md](setup.md), up to the setup page).
2. Point the app at the new project, with the **same `RATE_LIMIT_KEY`** as before, and run **Configure** on `/setup`. Don't sign up and don't press Claim: the restore brings back the admin and locks `/setup`.
3. Set the three variables above to the new project's values and run:

   ```sh
   scripts/ops/restore.sh porchlet-2026-12-28
   ```

   It stops without changing anything if the project has other migrations, or already has accounts, workspaces or files, or if a file in the backup isn't what was saved. The rows go in all or none. If it stops while uploading files, run it again with `--files-only`.
4. Sign in with your old password and authenticator code, and download a file. If codes are refused, turn off two-factor for that user (first section on this page) and enrol again.
5. Upgrade Porchlet if you need to, only now.

Try a restore once before you need it. The scripts are covered by `scripts/ci/backup-restore/test-backup-restore.sh`, which backs up and restores the local stack in CI. On 2026-12-29 the scripts also moved a small made-up instance from one hosted Supabase project to another, with v0.1.1 ([M6.md](milestones/M6.md), #268).

## Upgrade

Use this when you move an instance that has users to a newer Porchlet. Migrations on `main` never change once shipped ([ADR 0047](adr/0047-migration-gate.md)), so an upgrade is: back up, see what is pending, apply it, deploy. The setup wizard is not part of an upgrade: it is locked after the first setup and never runs again.

1. **Back up first**, rows and files: see [Back up and restore](#back-up-and-restore). Keep the folder until the upgrade has proved itself.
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

   (`db push --remote=<url>` was run with CLI 3.7.0 over the session pooler on 2026-12-29: it applied all 31 migrations to a new hosted project. Not run there: the dry run, and an upgrade of a hosted project that has users.) If a pending version is older than the newest one already applied, the CLI refuses it unless you add `--include-all`. Run the script from step 2 again: it must print nothing.
5. **Deploy the new app version after the migrations**, so the app never runs on a partial schema.

A free Supabase project that has been idle is paused and can't be reached: restore it in the Supabase dashboard before step 1.

The script is covered by `scripts/ci/pending-migrations/test-pending-migrations.sh`, which runs it on the local stack in CI.

## Set up a new instance

Moved to [setup.md](setup.md), the only setup guide: Supabase project, migrations, Vercel, the setup wizard (token permissions, SMTP, Claim) and the checks after.
