# 0024. Invites: Supabase's invite email, a link to copy, accept on POST, and cleanup of unused invited accounts

- Status: Accepted (2026-11-25, M2 PR 3). Builds on decision D2 in [M2.md](../milestones/M2.md) (option A, `auth.admin.inviteUserByEmail`), [ADR 0005](0005-secret-key-two-server-routes.md) (secret key), [ADR 0006](0006-inserts-through-security-definer-rpcs.md) (`create_invitation`, `accept_invitation`), [ADR 0018](0018-native-form-posts-redirect-with-message.md) and [ADR 0025](0025-workspace-pages-and-forms.md) (forms), [ADR 0023](0023-current-password-to-change-it.md) (emailed-link sessions).

## Context

M2 PR 3 builds the invite UI on PR 1's RPCs. D2 measured Supabase's side; building it raised six more questions, and `/review-critical` a seventh. Measured on the local stack (Supabase CLI 3.2.0, `supabase/gotrue:v2.198.0`, `supabase/postgres:17.12.0.000`, Mailpit v1.31.3, Next.js 16.4.6 `next start`, Playwright 1.65.1 with Chromium 1243, Node 22.23.5, Linux cloud container), with throwaway scripts against the stack:

| # | Measurement | Result |
|---|---|---|
| M1 | `inviteUserByEmail(email, { redirectTo })` with an `invite.html` template that prints `{{ .RedirectTo }}` inside a link's query | Supabase Auth's template is contextually escaped: in the query it comes out URL-encoded (`http%3a%2f%2f127.0.0.1%3a3000%2finvite%3ftoken%3d…`) |
| M1b | The same with `redirectTo` on another host (`https://evil.example/x?invite=1`) | Replaced by the site URL (`http://127.0.0.1:3000`); the invite is still sent |
| M2 | An invite is pending, the person signs up on their own after 61 s, then confirms | Sign-up answers OK and sends "Confirm your Porchlet account"; the invite email's link then answers `403 otp_expired`; the confirmation link works, but the password chosen at sign-up then answers `invalid_credentials` (a 60-character hash is stored, not theirs) |
| M3 | "Forgot password" for a pending invited account | Works: the reset link confirms the address and a new password can be set (then the invite link answers `403 otp_expired`) |
| M4 | Inviting a pending address again | A new invite email; the first link answers `403 otp_expired` |
| M5 | `delete from auth.users` (as `postgres`) of a pending invited account | Its `auth.identities` and `auth.one_time_tokens` rows go with it (0 left); its invite link answers `403 otp_expired`; a sign-up for that address afterwards stores the chosen password |
| M6 | The session the invite link gives | `amr` `[{"method":"otp"}]`, the same as a reset link, so ADR 0023's emailed-link rules apply |
| M7 | A cleanup delete while a confirmation of that account holds its row (two sessions) | The delete waited 2.1 s for the lock, re-checked, deleted 0 rows; the account stayed, confirmed |
| M8 | How long the invite email's sign-in part lasts (`invited_at` and `confirmation_sent_at` moved back) | 9 minutes: works; 11 minutes: `403 otp_expired`. It follows `otp_expiry` (600 s in `config.toml`, ASVS 5.0.0 6.5.5; 3600 s by default on hosted), not the invitation's 7 days |
| M9 | An address signs up (not confirmed yet), then is invited | `200`; Supabase Auth reuses that account and sets `invited_at` on it; the password hash the person chose stays (60 characters). An account an invite email created has none (0) |
| M10 | The cleanup's lookup with 10,000 accounts | 1.0 to 2.2 ms a call (3 calls), a sequential scan (0.6 ms): `lower(email)` has no index without `instance_id`. Supabase Auth stores addresses lower-cased (measured: `M4-Mixed-…@Example.TEST` stored lower case), but rows written another way may not be, so `lower()` stays |
| M11 | An address signs up with password P (not confirmed), then is invited, then the invite email's button is pressed | The invite reuses that account (M9) and the press confirms it: P then logs in (`/auth/v1/token`, 200). Found by `/review-critical` (section 7) |
| M12 | An invite is pending, the address signs up with password P after 61 s, then the invite email's button is pressed | No password is stored (`encrypted_password` empty), the email's link answers `403 otp_expired`, and P answers `invalid_credentials` |
| M13 | After M11, the invited person sets a password | The other login's refresh token answers `refresh_token_not_found` and P `invalid_credentials`; its access token gets 403 from `/auth/v1/user` but 200 from PostgREST until it expires (`jwt_expiry`, 3600 s) |
| M14 | The cleanup waits on an invited account's row lock (two sessions) while a new invitation for the address commits | With the open-invitation check written in the delete, the delete re-checked the row under its old snapshot and deleted the account; with the check in a volatile function, it kept it (`scripts/ci/db-race-check.sh` check 5, run both ways) |
| M15 | M11 again, with the confirm trigger and without the delete before the email | P answers `invalid_credentials` after the invited person's press |

## 1. Who sends the email, and with what key

As D2 chose: `auth.admin.inviteUserByEmail` with the secret key, in `src/lib/supabase/admin.ts` (one function, `sendInviteEmail`). The Server Action `inviteClient` calls it only after `create_invitation` succeeded **as the signed-in owner** (publishable key), so the owner check, the 20-pending and the 20-per-hour caps all run before any email. A client replaying the owner's request gets "You can't do that in this workspace." and no email is sent (E2E; planted case A6: sending first fails that test).

The design's `/api/invite` route became this Server Action (decision D5), so ADR 0005 is updated. `scripts/ci/check-secret-key-use.sh` (CI, Lint and types job) fails when the key's variable name, `sb_secret_`, `service_role` or `.auth.admin` appears in `src/` outside `admin.ts`, when anything but `src/app/w/actions.ts` imports `admin.ts`, or when `admin.ts` doesn't start with `import "server-only"` (Next.js then fails the build if a browser bundle imports it: `node_modules/next/dist/docs/01-app/02-guides/data-security.md`). Planted cases: each of those four fails the script. The existing bundle grep (`check-client-bundle.sh`) still passes on the build.

## 2. What the email's link is, and where its host comes from (threat T9)

`supabase/templates/invite.html`: `{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=invite&invite={{ .RedirectTo }}`. The link's host is Supabase Auth's own `site_url`, never anything the app or the request supplies. The Porchlet invite link travels inside it as `invite` (URL-encoded by Supabase Auth, M1), and `/auth/confirm` takes only the 64-hex token from it (`tokenFromInviteLink`: path `/invite`, `token` matching the format), never its host or path. A `redirectTo` on another host is replaced by the site URL (M1b), whose link then carries no token and is refused ("This link is not valid").

The app builds `redirectTo` and the copy link from a new server-only setting, `SITE_URL` (a bare http(s) origin; anything else and the invite is refused with "Something went wrong" and a log line).

| Option for the app's own URL | Coverage |
|---|---|
| The request's `Host` / `X-Forwarded-Host` | Rejected: T9 is exactly this. |
| **`SITE_URL` (chosen)** | Fixed per deployment, like Supabase's `site_url`, which it must match (hostname) for `redirectTo` to be kept (M1b). The M5 wizard sets both |
| Vercel's `VERCEL_URL` | Differs per deployment, so it wouldn't match Supabase's `site_url` on previews (**unverified**, not measured: no hosted invite test in this PR) |

## 3. How the invited person joins

- **Address with an account** (Supabase answers `422 email_exists`, D2): the owner copies the link `SITE_URL/invite?token=…` and sends it. `/invite` needs a session (the proxy sends signed-out visitors to `/login?next=…`), shows who is logged in, and accepts only when **Join workspace** is pressed (POST, threat T6). `accept_invitation` decides (wrong account, used, expired, withdrawn).
- **New address**: the email's link opens `/auth/confirm`, which shows **Accept invitation**. That POST verifies the Supabase token (`verifyOtp type invite`), accepts the Porchlet invitation in the same request, flags the new session as one that must choose a password (ADR 0021's cookie, as ADR 0023 does for reset links: the account has no password the person knows), and sends it to `/reset` with "You joined the workspace. Choose a password…". After saving, `/w` lists the workspace.

| Option for the new address | Coverage |
|---|---|
| Plan's wording: verify, set the password, then accept on `/invite` | The token has to survive `/reset`; the proxy's redirect to `/reset` (any app page while flagged) drops a query parameter, and a cookie adds state. Not built |
| **Verify and accept in one POST, then set the password (chosen)** | Nothing to carry. If accepting fails (withdrawn, expired), the person still gets a working account and is told to ask for a new invitation (`invite-not-joined`) |

**When the email's sign-in part has expired or is already used** (after `otp_expiry`, M8; or the person signed up on their own while invited, M2, or reset their password, M3): verifying fails, but the invitation may still be open. The action then sends a signed-in visitor to `/invite?token=…` with "The sign-in part of this email's link was already used…" and a **Join workspace** button, and a signed-out one to `/login` with that message and `/invite` as `next`. (A redirect to `/invite` that let the page itself redirect to `/login` showed the login form under the old URL: measured in E2E, so the action picks the page.) The email itself asked people not to sign up separately, because Supabase kept no usable password then (M2); since ADR 0027 a separate sign-up chooses its password after confirming, so the email now says that works too and the button is quicker (M2.md section 13). It says the button signs in only for a short while; "Forgot your password?" gives the invited address a password in both cases (M3), after which the email's button joins.

| Option for the short sign-in window (M8) | Coverage |
|---|---|
| **Keep `otp_expiry` at 10 minutes; say so in the email and the pages, and route an expired link to logging in, with "Forgot your password?" for a person with no password yet (chosen)** | Works for 7 days with one extra email after the window. ASVS 6.5.5 kept for every emailed link |
| Raise `otp_expiry` to its 24-hour maximum | One setting covers confirmation and reset links too, so all of them would break ASVS 6.5.5's 10 minutes, and 24 hours is still short of 7 days |
| A "send the email again" button for owners | Withdraw and invite again does this today (M4: a new email; the cleanup and a new account in between). Not built |

## 4. Showing the link to copy

The database keeps only the token's hash (PR 1), so the link exists only in `create_invitation`'s answer. `inviteClient` sets a cookie, `__Host-porchlet-new-invite` (`porchlet-new-invite` on plain-HTTP local runs) = `<workspace id>.<token>`, HttpOnly, `SameSite=Strict`, 5 minutes, then redirects to `/w/<id>?notice=…` on both paths (as ADR 0025 does for every success). The owner's page shows **Invite link** when that cookie is for this workspace.

| Option | Coverage |
|---|---|
| Token in the redirect's query (the first version) | Works with and without JavaScript, but the token lands in the owner's history and request logs (the project's rule: no secrets in logs), and a crafted URL could make an owner's page show another workspace's link as this one's (`/code-review` findings). Replaced |
| **A short-lived HttpOnly cookie bound to the workspace (chosen)** | Works with and without JavaScript; in no URL or log; a URL can't set it (E2E: a crafted `?invite=` shows no link; planted case: reading the query again fails that test). The link shows on each load for 5 minutes (Server Components can't delete a cookie), on that browser only |
| Return it as form state (React only) | No link at all for a native post (ADR 0018). Rejected |

The invitee's own link, `/invite?token=…`, still carries the token in its URL by nature (T6: whether Vercel logs query strings couldn't be measured, so its request logs are assumed to keep the token; M2.md section 10, Gaps). The token is useless without a confirmed session of the invited address (T5; 050's wrong-account tests, E2E).

## 5. Withdrawn and expired invitations delete the unused invited account (threat T8)

While Supabase's invited account exists, the person's own sign-up keeps no usable password (M2). D2 asked that revoking and expiry delete it.

Gobbu chose A on 2026-11-25 (13:56 UTC). Applied on `porchlet-test` the same day (M2.md section 10, Hosted).

| Option | Cost | Coverage |
|---|---|---|
| **A. In the database: an after-delete trigger on `invitations`, and an hourly Supabase Cron (`pg_cron`) job, both calling `private.delete_unused_invited_users()` (chosen)** | Migration `20261125030000_invite_cleanup.sql` (an index, two definer functions, a trigger, the job); `070_invite_cleanup.test.sql` (25 tests); `pg_cron` enabled (on hosted: `create extension pg_cron with schema pg_catalog`, supabase.com/docs/guides/cron/install) | Every way an invitation goes away (the owner's delete, a workspace cascade) and expiry (within the hour). Atomic with a concurrent confirmation (M7). No secret key. Deletes by SQL, which Supabase's docs allow ("You may delete users directly or via the management console", supabase.com/docs/guides/auth/managing-user-data); Supabase Auth writes no audit-log entry for it |
| B. `auth.admin.deleteUser` (secret key) in the revoke action, after a lookup of the account | A second secret-key use (ADR 0005 widens), a definer lookup by email | Revoke only; nothing at expiry (the person would need "Forgot password", M3); a confirmation between the lookup and the delete would delete a just-confirmed account |

Only accounts nobody used are deleted: invited, never confirmed, never signed in, checked in the delete itself. (The first version also required no password, from `/code-review`: an invite to an address whose own sign-up isn't confirmed yet marks that account invited too, M9. Section 7 removed that condition: the invite action now deletes such a sign-up before the email, so an invited account with a password is an unconfirmed sign-up that an invite reused: in a race, or through an invite sent from the Supabase dashboard; Gobbu approved deleting those.) And only while no invitation for the address is open in any workspace. The hourly job also requires an unaccepted Porchlet invitation (open or expired) for the address, so an address whose Porchlet invitations were all accepted, and a dashboard invite of an address Porchlet never invited, are left alone. A dashboard invite of an address with an unaccepted Porchlet invitation is treated as Porchlet's (owners add clients through Porchlet; the dashboard isn't a supported path). Each condition has a test and a planted case that fails it (M2.md section 10). Both functions are in `private` with no execute grant for the API roles.

## 6. Testing the hourly cap without breaking the other tests

The cap (20 per owner per hour, T7) is the only limit on invite emails (D2), and every E2E test acts as the one instance admin. `e2e/invite-cap.spec.ts` uses up the admin's hour, so it runs in its own Playwright project, `<browser>-cap`, which depends on `<browser>`: CI runs `--project=<browser> --project=<browser>-cap`. It sends through `create_invitation` (no email) across two workspaces until the database refuses, then shows the message on the page. Locally, run `scripts/e2e/make-admin.sh` again before each E2E run (a fresh admin, a fresh hour).

## 7. An earlier sign-up with the invited address (found by `/review-critical`)

Supabase's invite email reuses an unconfirmed account that a sign-up made, password included (M9), and pressing the email's button confirms it (M11). Anyone who knows a client's address could sign up with it before the owner invites it, and then log in with their own password once the client has joined. Only a password the invited person sets should ever open that account.

| Option | Coverage |
|---|---|
| **Before the email, delete the address's unconfirmed, never-signed-in account that has a password (chosen by Gobbu, 2026-11-25); and when an account Porchlet invited is confirmed, drop a password it already had (added after review, replacing the checks after the email below; OK'd by Gobbu 2026-11-25, 15:22 UTC)** | The invite then makes a fresh account with no password, and a sign-up after the invite stores none (M12). A sign-up in the moment between the delete and the email is reused by the invite with its password, but confirming the account (only possible through a link sent to the address) drops that password (M15), so only a password the confirming person sets opens it. A person's own unfinished sign-up is replaced by the invite (its confirmation link stops working; the invite email gets them in); in the rare race above, their own password is dropped when they confirm and they use "Forgot your password?" |
| Before the email, delete it; after the email, check again, resend once on a deletion, withdraw the invitation on a failed check (built in a345d9c and c72546f, replaced) | `/code-review` and `/review-critical` each found an outcome of the after-email branches that still left an invited account with an unknown password (a failed check after a resend, a failed withdrawal, a timeout that sent the mail); none of the branches could be tested. The trigger covers them all in one place, and pgTAP tests it |
| Accept the invitation only after the new password is saved at `/reset` | The other password still logs in between the press and the new password, and that access token keeps reading the workspace for up to an hour after it (M13) |

`public.clear_unconfirmed_signup(invitation_id)` (security definer, owner of an open invitation only) does the delete; the invite action calls it before `sendInviteEmail` and sends no email when it fails. An invite email's own account (no password), and any confirmed or signed-in account, stay. The trigger `clear_invited_password_on_confirm` (before update on `auth.users`, function `private.clear_invited_password_on_confirm()`) drops the password on the update that sets `email_confirmed_at` of an account with `invited_at` whose address an unaccepted Porchlet invitation names, when that update doesn't itself set the password (only possible by SQL: in supabase/auth v2.198.0 no Supabase Auth update writes both, and an admin update confirms first and writes the password in a later statement, M2.md section 10, Hosted). An account never invited, one invited outside Porchlet (the dashboard) whose address no unaccepted Porchlet invitation names, one confirmed with a password set in the same update (an admin), and an already confirmed account keep their passwords.

The cleanup (section 5) now deletes an unused invited account even when it has a password: after the delete before the email, only an unconfirmed sign-up that an invite reused can be one, and Gobbu approved deleting those through the invite path. Withdrawal and expiry then remove it with its invitation, so a later sign-up with the address works normally. Migration `20261125040000_invite_account_check.sql`; `080_invite_account_check.test.sql` (27 tests); the E2E test "someone's earlier sign-up with the address is replaced…" fails without the delete before the email (the invited person is the sign-up's account) and, with both parts removed, P logs in (200).

The same review found that the cleanup could delete an account being invited again at that moment: its delete waited on the row lock, then re-checked under a snapshot from before the new invitation (M14). The open-invitation check is now `private.has_open_invitation()`, a volatile function, whose query takes a fresh snapshot ("Function Volatility Categories" in the PostgreSQL docs).

Since [ADR 0027](0027-password-chosen-after-confirmation.md), the trigger `clear_password_on_confirm` drops such a password on every account's confirmation, not only for addresses a Porchlet invitation names; `clear_invited_password_on_confirm` is gone.

`clear_unconfirmed_signup` stays (Gobbu, 2026-11-26 01:37 UTC, after full project check 1's F5 measurement, M2.md section 18). For the password it is now a second layer: on the local stack with the call removed, the earlier sign-up's password was dropped at the confirm by the ADR 0027 trigger and never signed in, and only one E2E check (the account's id) failed. It is kept because without it the invited person's account keeps the earlier sign-up's user id and user metadata, which that other person chose; Porchlet reads no user metadata today.

Withdrawing is limited to invitations not yet accepted: [ADR 0026](0026-withdraw-only-unaccepted-invitations.md).

## Consequences

- New settings: `SITE_URL` (server only) and `SUPABASE_SECRET_KEY` now used by the app; `.env.example` documents both. `scripts/e2e/write-env.sh` writes both for the local stack only (it refuses a non-local API URL), into the git-ignored `.env.local` (mode 600).
- Hosted projects need the invite template and subject (the M5 wizard sets them, as for the confirmation and reset templates), `pg_cron`, and `SITE_URL` matching Supabase's `site_url`. On hosted Supabase the templates can be changed only with custom SMTP (measured on porchlet-test, 2026-11-25), so custom SMTP is required. With the default invite email the link is a GET that signs the person in and puts their tokens in the URL fragment (measured), which this ADR's template avoids.
- Owners learn whether an address has an account (T16, accepted in M2.md).
- An address invited to several workspaces keeps its pending account until the last open invitation goes.
- The cleanup scans `auth.users` once per deleted invitation (M10): about 1 to 2 ms at 10,000 accounts.
