# Requirements

This file replaces the functional requirements of the lost design doc ([ADR 0060](adr/0060-release-documents.md) decision 6, ticket #203). It lists every user story of the M0 to M5 and M7 specs and of the audit before the front end (M6 was the release), with its status on `main` today. Definition of done item 1 ([definition-of-done-1.0.md](definition-of-done-1.0.md)) is checked against this list: each row that is met or changed must work on Vercel and Netlify, on Chromium, Firefox and WebKit, and the check is recorded in a milestone doc.

How it was built:

- M3 (spec #48), M4 (spec #104) and M5 (spec #147) have spec issues with numbered user stories (US1 and so on). Their rows copy those stories in one plain sentence each. Status and proof come from the Converge section of each milestone doc ([M3 section 30](milestones/M3.md#30-milestone-check-and-close-issue-67), [M4 section 7](milestones/M4.md#7-converge-119), [M5 section 7](milestones/M5.md#7-converge-158)). The code was not re-verified for this file beyond checking that each named test file exists.
- M0, M1 and M2 have no spec issue and no numbered stories (they predate the spec-driven flow, ADR 0049). Their rows are derived by hand from the Scope section and the work table of each milestone doc, and are numbered here for the first time. They are marked "derived". The lost design doc may have worded them differently; nothing the design asked that no milestone doc carried is here.
- Status: **met** (a test or measurement exists and passed when recorded), **changed** (built, but differently from the story; the change is named), **dropped** (not built, with the reason). No story is dropped. "Met in part" is used where a milestone doc says so, with the missing part named.
- Test file paths are relative to the repository root. "Converge row" means the row of that name in the milestone doc's converge table.

## M0. Repo and pipeline (derived, 6)

Source: [M0.md](milestones/M0.md), Scope and Work and PRs.

| ID | Requirement | Status | Proof |
|---|---|---|---|
| M0-US1 | A maintainer gets a Next.js app on Supabase that was chosen after a one-day stack test. | met | M0.md "Decisions" (ADR 0001, 0002 with the stack test's measurements) |
| M0-US2 | A maintainer gets a CI pipeline (lint, types, database tests, E2E, secret scan, dependency scan, SAST, DCO, count cross-checks) that fails when its subject is bad. | met | M0.md "Every check shown failing on a planted bad case" (rounds A, B, C) |
| M0-US3 | A maintainer cannot merge to `main` without a PR and the required checks. | met | M0.md "Ruleset on `main`" (verified through the API, 2026-11-23) |
| M0-US4 | A new table or function in `public` starts with no access for `anon` and `authenticated`, and the `private` schema holds the `instance` table. | met | `supabase/tests/database/000_baseline.test.sql` |
| M0-US5 | A reader finds the licence (MIT), `.env.example` and the first decisions as ADRs. | met | M0.md "Decisions" (ADR 0001 to 0005, 0011); `LICENSE` |
| M0-US6 | A contributor's commits carry a DCO sign-off, checked in CI. | met | `scripts/ci/check-dco.sh`, `scripts/ci/test-check-dco.sh`; M0.md DCO rows |

## M1. Auth (derived, 13)

Source: [M1.md](milestones/M1.md), Scope and Work and PRs.

| ID | Requirement | Status | Proof |
|---|---|---|---|
| M1-US1 | A visitor signs up with an email address and confirms it with a link. | changed | `e2e/auth.spec.ts`. Changed in M2 PR 3b (ADR 0027): sign-up takes the email only, and the person chooses the password after confirming (see M2-US11) |
| M1-US2 | A confirmed user logs in with email and password; an unconfirmed user cannot. | met | `e2e/auth.spec.ts` |
| M1-US3 | A user logs out and the session ends. | met | `e2e/auth.spec.ts` (cookies gone, `/w` redirects to login) |
| M1-US4 | A user who forgot a password resets it through an emailed link used once. | met | `e2e/auth.spec.ts` (replayed link refused) |
| M1-US5 | Every user has a profile row made at sign-up, and reads and changes only their own. | met | `supabase/tests/database/010_profiles.test.sql` |
| M1-US6 | Pages behind sign-in send visitors to login and return them only to a same-site page. | met | `e2e/auth.spec.ts` (open-redirect cases) |
| M1-US7 | Every response carries the security headers and a per-request nonce CSP. | met | `e2e/headers.spec.ts`, `e2e/csp.spec.ts` |
| M1-US8 | A user who hits a rate limit sees a clear "too many attempts" message. | met | `e2e/rate-limit.spec.ts`, `e2e/auth.spec.ts` (real 429) |
| M1-US9 | Common and breached passwords are refused at sign-up, reset and login (ADR 0019, 0021). | met | `e2e/passwords.spec.ts` |
| M1-US10 | A session ends after 12 hours (24 until M6, ADR 0062), or after 2 hours idle (ADR 0020). | met | `supabase/tests/database/030_session_limits.test.sql`, `scripts/ci/session-limit-check.sh` |
| M1-US11 | Wrong-password logins are limited per IP and per account (ADR 0015, 0022). | met | `e2e/rate-limit.spec.ts`, `supabase/tests/database/020_rate_limit.test.sql`; SiegeKit R1h and R1 |
| M1-US12 | Changing a password needs the current one (ADR 0023). | met | `e2e/password-change.spec.ts` |
| M1-US13 | The auth forms answer with a message even without JavaScript or before the page is ready (ADR 0018). | met | `e2e/form-messages.spec.ts` |

## M2. Workspaces and invites (derived, 11)

Source: [M2.md](milestones/M2.md), section 1 Scope and section 3 PR breakdown. M2 closed with its done-when ("an owner invites a client, the client joins, and an outsider sees nothing") met on all three browsers in CI.

| ID | Requirement | Status | Proof |
|---|---|---|---|
| M2-US1 | The instance admin creates a workspace and its first owner. | met | `supabase/tests/database/040_workspaces.test.sql`, `060_instance_admin.test.sql`; `e2e/workspaces.spec.ts` |
| M2-US2 | An owner creates, renames and archives projects in a workspace. | met | `040_workspaces.test.sql`; `e2e/workspaces.spec.ts` |
| M2-US3 | An owner invites a client by email, and the client gets a link. | met | `supabase/tests/database/050_invitations.test.sql`; `e2e/invites.spec.ts` |
| M2-US4 | For an address that already has an account, the owner copies the link instead (decision D2). | met | `e2e/invites.spec.ts` |
| M2-US5 | An owner withdraws a pending invitation. | met | `050_invitations.test.sql`; `e2e/invites.spec.ts`; `e2e/confirm-steps.spec.ts` (asked first) |
| M2-US6 | An owner removes a client, and a client leaves a workspace. | met | `040_workspaces.test.sql`; `e2e/workspaces.spec.ts` (removed client's next load is refused); `e2e/confirm-steps.spec.ts` (asked first) |
| M2-US7 | Only the confirmed account whose email the invitation names can accept it, once, within 7 days. | met | `050_invitations.test.sql`; `e2e/invites.spec.ts` (wrong account, expired, used) |
| M2-US8 | Owners see their members' emails; clients see co-members' display names only (decision D3). | met | `supabase/tests/database/010_profiles.test.sql`, `040_workspaces.test.sql` (profiles widened to co-members) |
| M2-US9 | A person outside a workspace, or a client of another one, sees nothing of it. | met | `supabase/tests/database/005_policy_matrix.test.sql`; `e2e/workspaces.spec.ts`; SiegeKit R2 |
| M2-US10 | An owner can send only a limited number of invitation emails an hour. | met | `e2e/invite-cap.spec.ts` |
| M2-US11 | A new account chooses its password after confirming its email, so no password exists before confirmation (ADR 0027). | met | `supabase/tests/database/090_clear_password_on_confirm.test.sql`; `e2e/signup-confirm.spec.ts` |

## M3. Files and approvals (spec #48, 22)

Source: spec issue #48 user stories; status from [M3.md section 30](milestones/M3.md#30-milestone-check-and-close-issue-67) "AC5, Converge". The sentences are shortened from the spec.

| ID | Requirement | Status | Proof |
|---|---|---|---|
| M3-US1 | An owner uploads a file to a project as a deliverable. | met | `e2e/files.spec.ts` |
| M3-US2 | A client uploads a file to a project. | met | `e2e/files.spec.ts` |
| M3-US3 | A member sees a project's files with name, size, uploader, time and kind. | met | `e2e/files.spec.ts`; `e2e/file-uploader.spec.ts` (who and when, added by #264) |
| M3-US4 | A member downloads any file in their workspace's projects. | met | `e2e/files.spec.ts` (same bytes both ways) |
| M3-US5 | A download always saves as a file with its original name, never opening in the browser. | met | `e2e/files.spec.ts` headers; `e2e/hostile-names.spec.ts` (16 cases) |
| M3-US6 | A client marks a deliverable "approved" or "changes requested" with an optional comment. | met | `e2e/approvals.spec.ts`; `supabase/tests/database/150_approvals.test.sql` |
| M3-US7 | A client changes their decision later, and only the current one counts. | met | `e2e/approvals.spec.ts`; `150_approvals.test.sql` |
| M3-US8 | An owner sees each client's current decision and comment on each deliverable. | met | `e2e/approvals.spec.ts` |
| M3-US9 | A client deletes the files they uploaded. | met | `e2e/file-deletes.spec.ts`; `supabase/tests/database/140_file_deletes.test.sql`; `e2e/confirm-steps.spec.ts` (asked first) |
| M3-US10 | An owner deletes any file in their workspace. | met | `e2e/file-deletes.spec.ts`; `140_file_deletes.test.sql`; `e2e/confirm-steps.spec.ts` (asked first) |
| M3-US11 | A member gets a clear message when a file is over 4 MB, of a refused type, over the workspace quota or over the upload rate. | met | `e2e/upload-limits.spec.ts`; `supabase/tests/database/130_upload_limits.test.sql` |
| M3-US12 | The upload form works without JavaScript. | met | `e2e/upload-limits.spec.ts` (refusal, JavaScript off) at M3 close; the successful upload was a named gap, closed in M4 (M4-US13) by `e2e/upload-no-js.spec.ts` |
| M3-US13 | A file whose upload or delete was cut off shows "file missing" or "upload failed" and can be deleted. | met | `e2e/file-deletes.spec.ts`, `e2e/store-failure.spec.ts` |
| M3-US14 | An owner's workspace is limited to 200 MB of files. | changed | 200,000,000 bytes, per workspace (M3.md section 21); `e2e/upload-limits.spec.ts`, `130_upload_limits.test.sql` |
| M3-US15 | Each member is limited to 30 uploads an hour. | changed | Per account, not per membership (M3.md section 21); `130_upload_limits.test.sql` |
| M3-US16 | An outsider cannot list, download, upload, approve or delete in a workspace they are not in, through the app or by calling Supabase directly. | met | `e2e/files.spec.ts` (404s); `supabase/tests/database/120_files.test.sql`, `005_policy_matrix.test.sql` |
| M3-US17 | A client cannot approve a client upload, approve for someone else, or delete the owner's or another client's files. | met | `150_approvals.test.sql`, `140_file_deletes.test.sql`; `e2e/file-deletes.spec.ts` |
| M3-US18 | A removed member loses all file access at once. | met | `120_files.test.sql`, `140_file_deletes.test.sql`; race rows for removal |
| M3-US19 | An archived project keeps its files readable but takes no new uploads or approvals. | met | `120_files.test.sql`, `150_approvals.test.sql` (`project_archived`) |
| M3-US20 | Nobody can read, write, copy, move or sign anything in Storage directly. | met | `120_files.test.sql` (no `storage.objects` policy for `anon`, `authenticated`, `public`); SiegeKit R3 `storage-write` |
| M3-US21 | The bucket is created by a migration with its size limit and type list, and a changed bucket stops the app. | met | `120_files.test.sql`, `130_upload_limits.test.sql` |
| M3-US22 | SiegeKit's storage, access-control and backend checks have a real target in M3 (R3). | met | M3.md section 5 "R3 result" (SiegeKit PR 101); hosted file-type check was a gap, closed by M4 #117 |

## M4. Two-factor sign-in and account features (spec #104, 15)

Source: spec issue #104 user stories; status from [M4.md section 7](milestones/M4.md#7-converge-119).

| ID | Requirement | Status | Proof |
|---|---|---|---|
| M4-US1 | A user turns on two-factor sign-in on `/settings` with an authenticator app (QR code and secret text) and one code. | met | `e2e/settings-2fa.spec.ts`; hosted check A (#117) |
| M4-US2 | A user with two-factor on is asked for a code after the password or an emailed link, before any page behind sign-in. | met | `e2e/mfa-challenge.spec.ts` |
| M4-US3 | A user adds a backup factor and removes one, each only after a code in this session. | met | `e2e/settings-2fa.spec.ts` |
| M4-US4 | Every owner action needs a session that passed two-factor. | met | `supabase/tests/database/170_aal.test.sql`, `175_aal_catalog.test.sql`; `e2e/owner-mfa-required.spec.ts` |
| M4-US5 | An owner without two-factor gets "Turn on two-factor sign-in in Settings" with a link. | met | `e2e/owner-mfa-required.spec.ts` |
| M4-US6 | Wrong codes are limited to 100 a day per account. | met | `e2e/mfa-challenge.spec.ts` (101st code); SiegeKit R4 could not measure it (SiegeKit #125) |
| M4-US7 | An operator turns off a user's two-factor with a documented, tested script after an out-of-band identity check. | met | `scripts/ops/reset-2fa.sql`, `scripts/ci/reset-2fa/test-reset-2fa.sh`, `docs/operations.md` |
| M4-US8 | An owner resends a pending invitation with a new link, and the old link stops working. | met | `supabase/tests/database/180_resend_invitation.test.sql`; `e2e/resend-invitation.spec.ts` |
| M4-US9 | A user has a `/settings` page with their email, two-factor, account deletion and a link to change the password. | met | `e2e/settings-2fa.spec.ts` |
| M4-US10 | A client deletes their account after re-entering their password; their uploads and decisions stay as "a former member". | met | `supabase/tests/database/190_delete_account.test.sql`; `e2e/delete-account.spec.ts`; hosted check D |
| M4-US11 | Deletion is refused with a reason while the person owns a workspace or is the instance admin. | met | `190_delete_account.test.sql` (`owns_workspace`, `is_instance_admin`) |
| M4-US12 | Maintainers get the three error-handling refactors with no behaviour change. | met | M4 PRs 122, 123, 125 (tests unchanged) |
| M4-US13 | A successful upload with JavaScript off is proved by a test. | met | `e2e/upload-no-js.spec.ts` |
| M4-US14 | The SVG/HTML upload refusal and the download headers are checked on the hosted preview. | met (Chrome, Vercel) | M4.md #117 checks B and C. Firefox, WebKit and Netlify on hosted: see M5-US15 |
| M4-US15 | SiegeKit R4 and the milestone-end run are recorded. | met | M4.md #118 (R4 `code-limit` could not reach `/mfa`: SiegeKit #125) |

## M5. Setup wizard and hardening (spec #147, 16)

Source: spec issue #147 user stories; status from [M5.md section 7](milestones/M5.md#7-converge-158).

| ID | Requirement | Status | Proof |
|---|---|---|---|
| M5-US1 | `/setup` asks for a Supabase access token for this instance's project and does nothing for anyone without one. | met | `e2e/setup-wizard.spec.ts`, `e2e/setup-client.spec.ts`; hosted run (#157) |
| M5-US2 | The wizard refuses to configure anything until every shipped migration is applied, and names the command. | met | `e2e/setup-wizard.spec.ts`; hosted Check |
| M5-US3 | The wizard sets Supabase Auth to Porchlet's values in one step, with the operator's own SMTP required. | met | `e2e/setup-wizard.spec.ts` (PATCH body); hosted read-back (V5) |
| M5-US4 | The wizard stores the hash of `RATE_LIMIT_KEY` and checks `SITE_URL` and `TRUSTED_PROXY_HOPS`, refusing with a named reason. | met | `e2e/setup-wizard.spec.ts`; `supabase/tests/database/200_setup.test.sql` |
| M5-US5 | After sign-up and email confirmation, the wizard makes that account the instance admin and locks setup in one step. | met | `200_setup.test.sql`, race row `two_setup_claims`; hosted claim. The hosted admin came from the dashboard's Add user, not from `/signup` |
| M5-US6 | Once setup is locked, `/setup` and its actions answer 404. | met | `e2e/setup-wizard.spec.ts` (no login, client, admin); hosted 404 after the claim |
| M5-US7 | Each wizard run shows what it changed and what is missing, and is safe to run again before the lock. | met | `e2e/setup-wizard.spec.ts`, `e2e/setup-usability.spec.ts` |
| M5-US8 | An operator script lists objects in `deliverables` with no `files` row and, only when asked, removes them. | met (local only) | `scripts/ci/orphan-objects/test-orphan-objects.sh` (ADR 0057). Not run on a hosted project |
| M5-US9 | An operator upgrading gets a documented path that lists pending migrations and flags the ones that change rows. | met | `scripts/ci/pending-migrations/test-pending-migrations.sh`, `docs/operations.md` "Upgrade" |
| M5-US10 | A visitor of an instance whose Supabase is unreachable sees an "unavailable" page with status 503. | met (network errors and 5xx) | `e2e/unavailable.spec.ts`. The paused-project answer is a named gap (V4) |
| M5-US11 | An operator has an unauthenticated health URL: 200 when the database is reachable, 503 when not, nothing else revealed. | met | `e2e/health.spec.ts` |
| M5-US12 | The `/mfa` fail-closed paths are proved by E2E tests. | met | `e2e/mfa-fail-closed.spec.ts` |
| M5-US13 | The test lock gate treats locked shell tests as tests. | met | `scripts/ci/test-lock/test.py` (#155) |
| M5-US14 | The race-matrix row "finish_delete x member removal" describes today's check. | met | `supabase/tests/race/062_file_deletes.sh` |
| M5-US15 | The hosted checks M4 could not run are done where possible. | met in part | M5.md #156: phone, Firefox, WebKit and the `__Host-` cookie done; Netlify not run (named gap, D14 of spec #195) |
| M5-US16 | SiegeKit R5 runs against a wizard-made throwaway project, including `/setup` closed after the lock. | met in part | M5.md #157 and R5: no SiegeKit `/setup` check and no `ffuf` on the run machine; `/setup` closed shown by E2E and by hand |

## Audit before the front end (11)

Source: spec [#260](https://github.com/Gobbuwu/Porchlet/issues/260) (2026-12-28), US1 to US10. US11 was added while reading the Level 2 list (#270).

| ID | Requirement | Status | Proof |
|---|---|---|---|
| AU-US1 | An operator can follow every instruction in the setup, settings and operations docs after setup is finished, including replacing a lost key and reacting to a leak. | met | #261; [operations.md](operations.md) |
| AU-US2 | A maintainer's planted cases change live code, and a red nightly run is seen. | met | `scripts/ci/planted/test_superseded.py`, `scripts/ci/planted/test_constraints.py`; `.github/workflows/planted-alert.yml` |
| AU-US3 | An operator's setup wizard sets and checks every Supabase Auth value the tests rely on. | met | `e2e/setup-auth-values.spec.ts`; run on a hosted project on 2026-12-29 (M6.md, #263) |
| AU-US4 | A member sees who uploaded a file and when. | met | `e2e/file-uploader.spec.ts` |
| AU-US5 | A member gets Porchlet's own page when something fails, a page title that names where they are, and "Log out" on every signed-in page. | met | `e2e/error-pages.spec.ts` |
| AU-US6 | A member is asked before an action they can't undo runs. | met | `e2e/confirm-steps.spec.ts` |
| AU-US7 | An owner renames and deletes a workspace, and a member sets a display name. | met | `e2e/workspace-settings.spec.ts`; `supabase/tests/database/267_delete_workspace.test.sql` |
| AU-US8 | An operator has a backup and restore routine that has been tried, database and files. | met | `scripts/ci/backup-restore/test-backup-restore.sh` on two local projects; one hosted project to another on 2026-12-29 (M6.md, #268) |
| AU-US9 | A maintainer's local stack gives `service_role` the rights a hosted project does. | met | `supabase/tests/database/269_service_role_rights.test.sql` |
| AU-US10 | A maintainer can check "meets Level 2" requirement by requirement, against one ASVS version. | met | [asvs-level-2.md](asvs-level-2.md), ADR 0071 |
| AU-US11 | A member sees where they are signed in and ends other sessions, after entering their password. | met | `e2e/account-sessions.spec.ts`; `supabase/tests/database/069_account_sessions.test.sql`, `072_identity_checks.test.sql` (ADR 0072) |

## M7. The Porch light front end (spec #299, 11)

Source: spec [#299](https://github.com/Gobbuwu/Porchlet/issues/299), [M7.md](milestones/M7.md) section 17 (Converge). The hosted check ran on Vercel in Chromium, Firefox and WebKit on 2026-12-30; Netlify was not run, its builds are off.

| ID | Requirement | Status | Proof |
|---|---|---|---|
| M7-US1 | A client sees the work itself, large, with its name and two buttons. | met | `e2e/review.spec.ts` |
| M7-US2 | A client with several files waiting sees one at a time and can jump to another. | met | `e2e/review.spec.ts` |
| M7-US3 | A client sees that an answer was taken, and can change it. | met | `e2e/review.spec.ts`, `e2e/instant.spec.ts` |
| M7-US4 | A client with nothing waiting is told so. | met | `e2e/review.spec.ts` |
| M7-US5 | An owner adds a preview picture to a file that can't show itself. | met | `302_previews.test.sql`, `e2e/previews.spec.ts` |
| M7-US6 | An owner sees which files wait for whom and what each client said. | met | `e2e/owner-project.spec.ts` |
| M7-US7 | Projects, people and settings are separate pages. | met | `e2e/workspace-pages.spec.ts` |
| M7-US8 | A visitor gets a front door and a login page in Porchlet's look. | met | `e2e/front-door.spec.ts` |
| M7-US9 | Each page answers a click at once and works on a phone, with a keyboard, with a screen reader, without JavaScript and with reduced motion. | met in part | `e2e/instant.spec.ts`, `e2e/look.spec.ts`; no real phone or screen reader was used |
| M7-US10 | A member who removes an authenticator always sees "Authenticator removed." | met | `e2e/settings-removed.spec.ts` |
| M7-US11 | CI stops a change that makes pages heavy or sets a style attribute. | met | `scripts/ci/page-weight/` |

## Counts and open points

| Milestone | Stories | Met | Changed | Dropped | Of the met, in part or local only |
|---|---|---|---|---|---|
| M0 (derived) | 6 | 6 | 0 | 0 | 0 |
| M1 (derived) | 13 | 12 | 1 | 0 | 0 |
| M2 (derived) | 11 | 11 | 0 | 0 | 0 |
| M3 | 22 | 20 | 2 | 0 | 0 |
| M4 | 15 | 15 | 0 | 0 | 1 (M4-US14, Chrome on Vercel only) |
| M5 | 16 | 16 | 0 | 0 | 4 (M5-US8, US10, US15, US16) |
| Audit | 11 | 11 | 0 | 0 | 0 |
| M7 | 11 | 11 | 0 | 0 | 1 (M7-US9) |
| **Total** | **105** | **102** | **3** | **0** | |

Open points, not verified here:

- M0 to M2 rows are derived from milestone docs, not from a spec. If a copy of the design doc turns up, #203 compares the two and adds what is missing (ADR 0060 consequences).
- Statuses are the milestone docs' own. No test was re-run for this file.
- Netlify and Vercel ran the hosted feature check on 2026-12-28 (#207, M6.md): 26 of 26 tests in Chromium, Firefox and WebKit on each. The stories that suite covers are listed in `e2e/hosted/README.md`; the audit's stories came after it and have not run there.
