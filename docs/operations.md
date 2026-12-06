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
