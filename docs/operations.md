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

## When Supabase is paused or unreachable, and the health URL

Supabase pauses a free-plan project after a period of inactivity (check the current rule in the Supabase docs; it is theirs to change). While the project is paused, or during any outage, the app can't reach it. A visitor then sees "This service is unavailable right now. Try again in a few minutes." with status 503 and `Retry-After: 300` instead of a generic error ([ADR 0058](adr/0058-unavailable-page-and-health.md)). The page says nothing about the cause; the cause is in the server log, as a line starting `supabase unavailable:` with the error's name and status.

- **Restore a paused project** in the Supabase dashboard (Restore project). The app needs no change and no restart.
- **Watch it** with any uptime monitor that can poll a URL: `GET https://<your site>/api/health` answers `200` with exactly `{"status":"ok"}` when the app reaches Supabase, and `503` with exactly `{"status":"unavailable"}` when it doesn't. The URL needs no login, sets no cookie, is never cached, and returns nothing else. Porchlet doesn't rate limit it (your host's limits apply).
- **What counts as unreachable**: a network error or timeout (5 seconds for the health check), or an answer with status 500 or higher. A refusal such as a wrong key (4xx) is not an outage, and the health URL still answers 200 then: it checks that the database answers, not that the instance is configured. What Supabase answers for a paused project is not yet recorded (spec #147 V4): until it is, treat a monitor alert as "unreachable or paused" and check the dashboard.
- Keep-alive pings to stop the pause are out of scope.
