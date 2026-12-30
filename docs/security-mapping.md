# Security mapping

This file replaces the security mapping of the lost design doc ([ADR 0060](adr/0060-release-documents.md) decision 6, ticket #203). It lists every row of the threat models in [M0.md](milestones/M0.md) to [M5.md](milestones/M5.md) and [M7.md](milestones/M7.md), with its OWASP ASVS 4.0.3 item, its control, its check and its latest recorded result. Definition of done item 3 ([definition-of-done-1.0.md](definition-of-done-1.0.md)) is checked against this list: each check must be run with the expected result and recorded.

How to read it:

- **Rows.** 101 threat rows were read (M0 8, M1 26, M2 18, M3 16 in its final model, M4 12, M5 11, M7 10). Rows that are the same threat in two milestones are merged into one (10 rows merged into 5, below), leaving **91 rows**. The M3 threat model was replaced by the re-plan (spec #48); the first model's rows that have no successor are listed at the end.
- **IDs.** M0 and M1 rows had no IDs; they are numbered here (M0-T1.., M1-P1.. for the profiles table, M1-A1.. for sign-up, login, reset and session). M2 to M5 keep their own T numbers. A merged row carries the first ID and names the others.
- **ASVS item.** M4 and M5 name ASVS 4.0.3 items in their threat models; those are copied. M7 names ASVS 5.0.0 items, the version used since ADR 0071; its table says so. M0 to M3 name none (M1 maps ASVS 5.0.0 in a separate table, in M1.md). For those rows the 4.0.3 item was **assigned for this file**, from the control, by hand: treat it as a proposal for the review of #203 to confirm. "No exact item" marks a threat the 4.0.3 chapters do not name; the closest item is given.
- **Result.** The result says whether the check passed when it was recorded, and where. It does not say the control meets the item at its level: for that, M1.md's ASVS 5.0.0 table is the record for the auth items, and some numbers there differ from the 4.0.3 text (for example the password length in item 2.1.1 and the session limits in item 3.3.2). Run names: R1 (local, M1), R1h (hosted login, M1), R1p (Vercel preview, M1, partial), R2, R3, R4, R5 (SiegeKit runs in M2, M3, M4, M5). "CI" means the check runs on every PR; its latest result is the check run on `main` at `75ac5fd` (M5 close, read 2026-12-09): 13 of 15 check runs succeeded, `DCO sign-off` was skipped on that commit and `Registry signatures` (a check that is not required to merge, M0.md Gaps) failed.
- **Not run.** "Not run" means the check never ran or only part of it ran; the part is named. Nothing here is a new measurement.

## M0. Repo and pipeline

| ID | Threat | ASVS 4.0.3 | Control | Check | Latest result |
|---|---|---|---|---|---|
| M0-T1 | Secret committed to git | 2.10.4 | `.env*` ignored; secret scanning and push protection; gitleaks (with a Supabase key rule and a canary) on full history | CI gitleaks job; its canary step | Pass. Canary fails the job unless gitleaks finds exactly 1 finding (M0.md, checked on a real key format 2026-11-24); SiegeKit R1 to R5 repository checks: 0 findings, except the allowlisted `common-passwords.ts` lines (R1, SiegeKit #82) |
| M0-T2 | Secret key shipped to browsers; also M2-T10 (secret key used beyond the invite email) and M3-T12 (secret key misused or leaked) | 2.10.4, 6.4.1 | Server-only secret key in `admin.ts` and the listed callers (ADR 0005 as amended); grep of `.next/static` for `sb_secret_` | CI Build x3 grep; `scripts/ci/check-client-bundle.sh`; `scripts/ci/check-secret-key-use.sh` (self-tests `test-check-*.sh`); SiegeKit `served-secrets` | Pass. M0 planted round A (all three builds failed on a planted key); R1p, R2: `served-secrets` 0 findings, bundle clean; R2b `backend-live` refused. M4 #117 and M5 changed no key use. R4, R5 `backend-live` 0 |
| M0-T3 | Malicious or vulnerable dependency | 14.2.1, 14.2.4 | Exact pins, lockfile, 7-day age rule, per-dependency review note, npm audit, OSV-Scanner, Dependabot, registry signatures | CI Dependency scan; Registry signatures workflow | Pass for audit and OSV (M0 planted lodash: 4 advisories, both failed, then passed). Registry signatures is not required and last failed on `main` at `75ac5fd`; M0.md Gaps records earlier failures from npm's CDN copies. Dependabot alerts: triage is M6 spec #195 D16, not yet recorded here |
| M0-T4 | Compromised CI workflow or action | 1.14.3, 14.2.4 | `permissions: {}` by default, actions pinned by SHA, binaries by checksum, images by digest, `persist-credentials: false`, no secrets in CI | CodeQL and Semgrep on workflows; Dependabot for actions | Pass. M0 planted round A: CodeQL "2 new alerts including 1 critical", Semgrep 3 findings on a planted workflow injection. Semgrep image and Playwright image digests are bumped by hand (M0.md Gaps) |
| M0-T5 | A new table or function open to `anon` by default | 4.1.1, 4.1.3 | Default-privilege revokes in the first migration; RLS on every public table | `supabase/tests/database/000_baseline.test.sql`; CI Database tests | Pass. M0 planted `public.planted` with RLS off: pgTAP test 1 and the count check failed (round B). Since then 000_baseline carries catalog gates (ADR 0038) |
| M0-T6 | Unreviewed change reaching `main` | 1.1.1 | Ruleset: PR required, required checks, up to date, no force push, linear history | GitHub rules API | Pass. Read through the API 2026-11-23: active with 14 required checks (M0.md "Ruleset on `main`"). Not re-read for this file |
| M0-T7 | Commit without sign-off | 1.1.1 | DCO check script with a self-test | CI DCO job; `scripts/ci/test-check-dco.sh` | Pass. Self-test runs every time (unsigned, wrong signer, wrong count, empty range, bot cases); the live check was skipped on the `main` commit `75ac5fd` (it checks PR commits) |
| M0-T8 | A check that silently checks nothing | 1.1.1 | Count cross-checks (pgTAP files and tests, tables vs `-- Covers:`, gitleaks commits, OSV packages, DCO commits); canary for gitleaks | `scripts/ci/db-count-check.sh` and its self-test; CI cross-check steps | Pass. Planted `public.planted` failed the count check (M0 rounds A and B); the round C revert exposed delete-only commits (M0.md Gaps), now counted the same way |

## M1. Profiles table

Source: M1.md "Threat model (profiles)". Test numbers are in `supabase/tests/database/010_profiles.test.sql` (shown failing on planted cases, M1.md "Every test shown failing on a planted bad case").

| ID | Threat | ASVS 4.0.3 | Control | Check | Latest result |
|---|---|---|---|---|---|
| M1-P1 | Reading another user's profile | 4.2.1, 4.1.3 | Select policy `id = (select auth.uid())`; RLS on | `010_profiles.test.sql` 22, 23, 33 | Pass; also through the API on the local stack and on `porchlet-test` (M1.md "How it was verified"). Widened later to co-members on purpose (M2-US8) |
| M1-P2 | Changing another user's profile | 4.2.1, 4.1.3 | Update policy `using` and `with check` on `id` | `010_profiles` 25, 32, 35 | Pass (M1 "How it was verified": PATCH changed only the caller's row) |
| M1-P3 | Taking over another profile by changing `id` | 4.1.3 | No update grant on `id` | `010_profiles` 10, 26 | Pass (M1) |
| M1-P4 | Forging `created_at` | 5.1.2 | No update grant on `created_at` | `010_profiles` 11, 27 | Pass (M1) |
| M1-P5 | Creating or deleting profiles directly | 4.1.3, 4.1.5 | No insert or delete grant | `010_profiles` 13, 14, 28, 29 | Pass (M1) |
| M1-P6 | Anonymous access | 4.1.1 | No `anon` grants | `010_profiles` 7, 12, 34; `000_baseline` 2 | Pass (M1); R2b `backend-live` refused all tables |
| M1-P7 | Calling the trigger function over the API | 4.1.3 | In `private`, no execute grant | `010_profiles` 18, 19 | Pass (M1) |
| M1-P8 | Search-path hijack in a `security definer` function; also M2-T15 and M3-T15 (helpers or RPCs exposed or hijacked) | 4.1.3, 1.4.4 | `set search_path = ''`, schema-qualified names, helpers in `private`; catalog gates (ADR 0038) | `010_profiles` 17; `000_baseline`; `005_policy_matrix.test.sql`; M4's `175_aal_catalog.test.sql` | Pass (CI Database tests; M3 converge, M4 converge) |
| M1-P9 | Oversized display name | 5.1.3 | `check (char_length(display_name) <= 80)` | `010_profiles` 30, 31 | Pass (M1) |
| M1-P10 | A user with no profile, or an orphan profile | 5.1.4 | Trigger on insert; `on delete cascade` | `010_profiles` 20, 21, 36 | Pass (M1) |
| M1-P11 | A permissive policy added later by mistake | 4.1.3, 4.1.5 | `policies_are` lists exactly the expected policies, each checked | `010_profiles` 5, 6; `005_policy_matrix.test.sql` | Pass (M1; matrix added in M3) |

## M1. Sign-up, login, reset and session

Source: M1.md "Threat model (sign-up, login, reset, session)".

| ID | Threat | ASVS 4.0.3 | Control | Check | Latest result |
|---|---|---|---|---|---|
| M1-A1 | Session token stolen by injected script | 3.4.2, 14.4.3 | HttpOnly cookie; nonce CSP with `strict-dynamic`, no `unsafe-inline` or `unsafe-eval` in production | `e2e/auth.spec.ts` (cookie flags, `document.cookie`), `e2e/csp.spec.ts`, `e2e/headers.spec.ts` | Pass (M1); CI. R1p: no key or token in served files. M3 re-plan kept the CSP unchanged (spec #48 D12) |
| M1-A2 | Session cookie sent over plain HTTP or to other hosts | 3.4.1, 3.4.4 | Over HTTPS: `Secure`, `__Host-` prefix, `Path=/`, no `Domain` | `e2e/auth.spec.ts` (login replayed with `X-Forwarded-Proto: https`) | Pass (M1). Over real HTTPS: M5 #156 inspected the `__Host-` set-up cookie on the hosted preview in Chromium, Firefox and WebKit (M5.md #156) |
| M1-A3 | Cross-site request forgery on Server Actions and the login form; also M2-T14, M3-T13, M5-T8 (CSRF on new actions and on `/setup`) | 4.2.2, 3.4.3 | Next.js compares Origin with Host; `SameSite=Lax`; CSP `form-action 'self'`; the download is a GET that writes nothing | `e2e/auth.spec.ts` foreign-Origin replay; one replay per milestone on a new write; `e2e/host-headers.spec.ts` | Pass (M1 to M5 records). R1 ZAP "Absence of Anti-CSRF Tokens" x3: false positives, Next.js refused the foreign Origin (SiegeKit #84). R2 ground-truth replays: all refused |
| M1-A4 | Open redirect after login | 5.1.5 | `safeNext()` accepts same-site paths only | `e2e/auth.spec.ts` (four hostile values land on `/w`) | Pass (M1) |
| M1-A5 | Account enumeration through the app's pages | no exact item (closest 2.2.1) | Same message for known and unknown emails on sign-up, login and reset | `e2e/auth.spec.ts` (duplicate sign-up, unknown reset, unknown login) | Pass (M1). See M2-T16 for the one accepted exception, owners |
| M1-A6 | Confirmation or reset link used twice, or by a mail scanner | 2.3.1, 2.5.6 | One-time token hash, verified on POST only; 10-minute expiry | `e2e/auth.spec.ts` (replay refused; opening the link alone doesn't confirm) | Pass (M1) |
| M1-A7 | Login before confirming the email | no exact item (closest 2.3.1) | `enable_confirmations = true` | `e2e/auth.spec.ts` | Pass (M1); M5 wizard sets it on hosted (`mailer_autoconfirm` false), read back (V5, #157) |
| M1-A8 | Sign-up leaves a user with no profile | 5.1.4 | PR 9's trigger | `e2e/auth.spec.ts` (one profile row through the API) | Pass (M1) |
| M1-A9 | Weak passwords | 2.1.1 | Minimum length 12 characters, enforced by Supabase Auth and by the app's own check (ADR 0021, ADR 0062) | `e2e/auth.spec.ts` (5-character reset password refused with the browser check off); `e2e/password-length-12.spec.ts` (11 refused, 12 accepted) | Pass (M1 at 10; M6 #214 at 12, the 4.0.3 L2 value; M1.md maps 5.0.0 item 6.2.1 (8) instead) |
| M1-A10 | Common or breached passwords | 2.1.7 | Bundled list and Pwned Passwords range API (ADR 0019); re-checked at every login, forced change (ADR 0021) | `e2e/passwords.spec.ts` | Pass (M1, live checks 2026-11-24) |
| M1-A11 | A stolen or forgotten session that never ends | 3.3.2 | `auth.sessions.not_after` set by triggers: 12 h absolute (24 h until M6 #214), 2 h idle (ADR 0020, ADR 0062; 30-minute idle alternative not met) | `supabase/tests/database/030_session_limits.test.sql`, `214_session_lifetime_12h.test.sql`; `scripts/ci/session-limit-check.sh` against the real Auth server | Pass (M1; CI) |
| M1-A12 | Old sessions after a password reset | 3.3.1 | Supabase ends the account's other sessions, and their access tokens stop at once (ADR 0069) | `e2e/auth.spec.ts` (other browser signed out) | Pass (M1) |
| M1-A13 | Session stays usable after logout | 3.3.1 | `signOut({ scope: "local" })` revokes the refresh token and clears cookies | `e2e/auth.spec.ts` | Pass (M1). The access JWT stays valid up to its expiry (M1.md ASVS table, 7.4.1) |
| M1-A14 | Expired access token | 3.4.2 | Proxy refreshes it and writes rotated, hardened cookies | `e2e/auth.spec.ts` (forced expiry, rotated token, cookie still HttpOnly) | Pass (M1) |
| M1-A15 | Brute force and floods on login, sign-up and reset | 2.2.1, 11.1.4 | Porchlet's per-IP and per-account limiter (ADR 0015, atomic ADR 0022) plus Supabase's limits as a backstop; "too many attempts" on any 429 | `e2e/rate-limit.spec.ts`; `supabase/tests/database/020_rate_limit.test.sql`; SiegeKit `login-throttle`, `login-spray`, `signup-limit`, `reset-limit` | Pass. R1h (hosted): limited after 6 of 40 and 16 of 40; R1 (local): same; R2: sign-up limited after 11 of 20, reset after 2 of 20 (SiegeKit #81 fixed). In R1, sign-up and reset checks gave false positives (#81); Porchlet's own curl measurement covered them. Reset has no E2E limit test of its own (M1.md R1 Gaps) |

## M2. Workspaces and invites

Source: M2.md section 4. T17 is merged into M4-T1 and T10 into M0-T2, T14 into M1-A3, T15 into M1-P8 (marked there).

| ID | Threat | ASVS 4.0.3 | Control | Check | Latest result |
|---|---|---|---|---|---|
| M2-T1 | Client of workspace Y, or an outsider, reads workspace X (rows, pages) | 4.2.1, 4.1.3 | Select policies by membership; uuids; pages call `notFound()` when RLS returns nothing | pgTAP per table (`040`, `050`, `005_policy_matrix`); `e2e/workspaces.spec.ts`; SiegeKit `access-control` | Pass. R2: the one medium on `GET /w` was the RSC prefetch, a false positive (SiegeKit #96); ground-truth replay confirmed. R3, R4, R5: C gets 404, no login gets 307 |
| M2-T2 | Writing into another workspace, or "my row, your project" | 4.2.1, 4.1.3 | Inserts only through RPCs; composite keys | pgTAP; SiegeKit `access-control-write` | Pass. R2: 1 high and 10 medium findings were false positives (SiegeKit #95); ground truth: B and C 22 of 22 replays refused, no login 11 of 11 refused, A 10 of 11 changed the database. R3, R4, R5: same 2 known false mediums (SiegeKit #119) |
| M2-T3 | Client makes themselves owner | 4.1.2, 4.1.3 | No insert or update grant on `workspace_members`; role set only in RPCs | `040_workspaces.test.sql`, `160_member_role_check.test.sql` | Pass (CI) |
| M2-T4 | Guessing or reusing invite tokens | 2.3.1 | 32 random bytes, stored as sha256, 7-day expiry, one use (atomic update) | `050_invitations.test.sql` (wrong, expired, used, two accepts at once); race checks | Pass (M2 PR 1, CI) |
| M2-T5 | The wrong account accepts an invite | 4.1.3, 4.2.1 | Accept checks the JWT email against the invitation and that it is confirmed | `050_invitations.test.sql`; `e2e/invites.spec.ts` (second account) | Pass (M2 PR 3, CI) |
| M2-T6 | Invite token leaks from the URL | 8.3.1 | Accept only on POST; `Referrer-Policy: same-origin` (ADR 0013); Vercel keeps the URL in its logs | `e2e/invites.spec.ts` (GET alone doesn't accept) | Pass for the app side. Whether Vercel logs query strings is unverified (M2.md section 7, Gaps): assumed yes |
| M2-T7 | Owner floods an address with invite emails | 2.2.1, 11.1.4 | Cap in `create_invitation` (Supabase applies no per-address limit to admin invites, measured) | `050_invitations.test.sql`; `e2e/invite-cap.spec.ts`; SiegeKit `rate-limit` | Pass for the cap. R2 `rate-limit` on the invite form: false positive, 20 answers were 307 to `/login` (SiegeKit #94); so SiegeKit did not measure this row |
| M2-T8 | Pending invite blocks the person's own sign-up | 11.1.5 | Measured in D2; invite page wording; pending user deleted on revoke and expiry | `e2e/invites.spec.ts`; `070_invite_cleanup.test.sql`, `080_invite_account_check.test.sql` | Pass (M2 PR 3 and follow-up, section 13; hosted rollout checked) |
| M2-T9 | Invite link points at an attacker's host | 5.1.5 | Link built from a configured site URL; Supabase `uri_allow_list` | `e2e/host-headers.spec.ts` (app reached by another host name) | Pass (M2 section 13). Hosted `uri_allow_list` is set by the M5 wizard and read back (V5, #157) |
| M2-T11 | Removed member keeps access; also M3-T4 (removed member keeps file access) | 4.1.1, 4.1.3 | RLS checks membership on every query; each file action authorized once, at its first RPC, under a share lock; no tokens outlive the request | pgTAP (`040`, `120`, `140`); race matrix (`supabase/tests/race/`); `e2e/workspaces.spec.ts` | Pass (M2 converge; M3 converge US18; race rows) |
| M2-T12 | Owner removes themselves and orphans the workspace | 4.1.3 | Delete policy: the owner can't delete their own row; clients can leave | `040_workspaces.test.sql` | Pass (CI). Account deletion also refuses owners (M4-T10) |
| M2-T13 | Co-members' private data leaks | 4.2.1, 8.3.4 | Profiles show `display_name` only; emails only to owners (D3) | `010_profiles`, `040_workspaces.test.sql` (client calls the member RPC and gets nothing) | Pass (CI) |
| M2-T16 | Owner learns which addresses have accounts | no exact item (closest 2.2.1) | Accepted gap: invite answers `422 email_exists` to owners (the admin in MVP) | none | Not run: no check exists, the row is an accepted gap recorded in M2.md D2 |
| M2-T18 | A password stored before the address was confirmed stays usable after it is | 2.3.1 | Confirm trigger drops it; sign-up takes no password; confirm-link sessions choose one (ADR 0027) | `090_clear_password_on_confirm.test.sql`; `e2e/signup-confirm.spec.ts` | Pass (M2 section 11, CI) |

## M3. Files and approvals (final model, M3.md section 19)

| ID | Threat | ASVS 4.0.3 | Control | Check | Latest result |
|---|---|---|---|---|---|
| M3-T1 | Outsider or another workspace's member reads a file or its row | 4.2.1, 4.1.3 | `files` select by membership; the download route reads the row with the member's session first and answers 404 otherwise | `120_files.test.sql`; `e2e/files.spec.ts`; SiegeKit `access-control` | Pass. R3: C 404, no login 307, 1 expected low `b-only-read` (B is a client); R4, R5 the same; ground-truth dump identical before and after |
| M3-T2 | Upload into another workspace or project | 4.1.3, 4.2.1 | `add_file` checks membership and project under locks; server stores only at the returned path; composite FK | `120_files.test.sql`; `e2e/files.spec.ts` | Pass (M3 converge US16). R3 `access-control-write`: 2 false mediums (SiegeKit #119); ground-truth replays refused |
| M3-T3 | Anyone reads, writes, copies, moves or signs in Storage directly | 4.1.1, 12.4.1 | Private bucket, no `storage.objects` policy for `anon` or `authenticated` | `120_files.test.sql`; SiegeKit `storage-write` | Pass. R3: refused locally and on `porchlet-test`; R4 local; R5 hosted on `porchlet-throwaway`. `storage-write` tries the bucket root only (M3.md R3 Gaps), so it covers this row, not paths below it |
| M3-T5 | Storage filled | 12.1.1 | 4 MiB cap, 200 MB quota, 30 uploads an hour, all in `add_file` under the workspace lock | `130_upload_limits.test.sql` (47 tests); `e2e/upload-limits.spec.ts` | Pass (M3 converge US11, US14, US15) |
| M3-T6 | Quota or rate beaten by two uploads at once | 11.1.6 | Workspace row lock in `add_file` | Race check (`supabase/tests/race/`) | Pass (M3 converge, race matrix) |
| M3-T7 | Member forges `kind`, `uploaded_by` or a path | 5.1.2, 4.1.3 | `add_file` sets them; paths are the generated `object_path` column, used only after a row read | `120_files.test.sql`; `e2e/files.spec.ts` | Pass (M3 converge) |
| M3-T8 | Uploaded file runs script | 12.2.1, 12.5.2 | ADR 0034 type list; downloads are attachments with `nosniff` and `sandbox` | `130_upload_limits.test.sql` (bucket and `add_file`); `e2e/files.spec.ts`, `e2e/hostile-names.spec.ts` headers on 3 browsers | Pass. R3: SVG and HTML uploads refused, PDF downloads as `attachment`, `nosniff`, sandbox CSP, local stack. Hosted: M4 #117 checks B and C pass in Chrome on Vercel; Firefox and WebKit on hosted are not run for the files specs (M3.md converge gaps), Netlify not run |
| M3-T9 | Header injection or spoofing through the file name | 12.3.1 | Text rule on names (ADR 0039); RFC 6266 `filename*` | `e2e/hostile-names.spec.ts` (16 cases, exact `Content-Disposition`) | Pass (M3 converge US5) |
| M3-T10 | Client deletes the owner's or another client's file | 4.1.3, 4.2.1 | `start_delete` decides once under locks; `finish_delete` only completes | `140_file_deletes.test.sql`; `e2e/file-deletes.spec.ts` | Pass (M3 converge US9, US10, US17) |
| M3-T11 | Approval forged for someone else or on a client upload | 4.1.3, 4.2.1 | `set_approval`: `auth.uid()`, clients only, deliverables only, active projects only | `150_approvals.test.sql` (38 tests); `e2e/approvals.spec.ts` | Pass (M3 converge US6 to US8, US17). R3: ground-truth replay of approval by the allowed account changed the row, others did not |
| M3-T14 | Object left without its row (upload racing a delete) | 11.1.6 | File states with compare-and-set under the row lock; 15-minute store lease; rows deleted only from `deleting` with no object | Race matrix (`062_file_deletes.sh`, `063_set_approval.sh`); `e2e/store-failure.spec.ts` | Pass for the checks that exist. ADR 0036 assumption I4 (an object landing after the lease, no cleanup job) and a 60 s store on hosted are untested (M3.md converge gaps); the M5 orphan script lists such objects (M5-US8, local only) |

## M4. Two-factor sign-in and account features

| ID | Threat | ASVS 4.0.3 | Control | Check | Latest result |
|---|---|---|---|---|---|
| M4-T1 | Stolen owner password changes a workspace; also M2-T17 and M3-T16 (owner actions without 2FA, deferred to M4) | 2.8, 4.1.3, 4.3.1 | `aal2()` on owner checks (ADR 0050 decision 3) | `170_aal.test.sql`; `e2e/owner-mfa-required.spec.ts` | Pass (M4 converge US4, D2, D3; hosted rollout read-back, #117) |
| M4-T2 | Stolen password of an enrolled user reads data via REST | 4.1.1, 4.1.3 | Restrictive `mfa_ok()` policy on every table and definer function | `170_aal`, `175_aal_catalog` | Pass (M4 converge D2, D3) |
| M4-T3 | A new table or function forgets the check | 4.1.5, 1.4.4 | Catalog test | `175_aal_catalog.test.sql` (fails on a planted table) | Pass (M4 converge) |
| M4-T4 | Guessing the 6-digit code | 2.2.1 | 100 wrong codes a day per account (ADR 0053) | `e2e/mfa-challenge.spec.ts` (101st code); SiegeKit R4 `code-limit` | E2E pass (M4 converge US6). SiegeKit R4 `code-limit` did not run: it could not reach `/mfa` (SiegeKit #125); R5 the same. So the SiegeKit half is not run |
| M4-T5 | Password thief turns 2FA off | 2.8, 3.7.1 | Unenroll needs AAL2 | `e2e/settings-2fa.spec.ts` (removing a factor asks for its code) | Pass (M4 converge D6; U4 measured, 422) |
| M4-T6 | Reset link bypasses 2FA | 2.5.6, 2.5.7 | Reset gives AAL1; `/mfa` still required | `e2e/mfa-challenge.spec.ts` (U2 reset link) | Pass (M4 converge US2) |
| M4-T7 | Lost-device recovery without identity proof | 2.5.7 | Operator script after an out-of-band check | `scripts/ci/reset-2fa/test-reset-2fa.sh`; `docs/operations.md` | Pass (M4 converge US7, CI Database job) |
| M4-T8 | Code replay inside its 30 s window | 2.8.4 | One-use guard (ADR 0053); Supabase verify alone accepted a reused code locally (U6) | `e2e/mfa-challenge.spec.ts` (same code twice) | Pass with the guard (M4 converge D5). The behaviour of Supabase itself is not reported upstream (Gobbu's call) |
| M4-T9 | Account deletion by a session thief or CSRF | 3.7.1, 4.2.2 | Current password plus AAL2 if enrolled; Origin check | `e2e/delete-account.spec.ts`; `190_delete_account.test.sql` | Pass (M4 converge US10); hosted check D (Chrome, Vercel) |
| M4-T10 | Deletion leaves a workspace without owner, or drops a client's decisions | 8.3.2, 4.1.3 | `owns_workspace` refusal; `set null` references (ADR 0055) | `190_delete_account.test.sql`; `supabase/tests/race/190_delete_account.sh` | Pass (M4 converge US11, D9) |
| M4-T11 | Resend used to mail-bomb or revive used links | 2.2.1, 4.1.3 | Hourly limit; `invitation_used` | `180_resend_invitation.test.sql`; `supabase/tests/race/180_resend_invitation.sh`; `e2e/resend-invitation.spec.ts` | Pass (M4 converge US8) |
| M4-T12 | Hosted file-type refusal or headers differ from local | 12.1.1, 12.5.2 | Hosted check | M4.md #117 checks B and C | Pass in Chrome on Vercel with `porchlet-test` (M4.md #117). Firefox, WebKit and Netlify not run for this check |

## M5. Setup wizard and hardening

| ID | Threat | ASVS 4.0.3 | Control | Check | Latest result |
|---|---|---|---|---|---|
| M5-T1 | First comer claims a fresh instance | 1.4.1, 4.1.1 | Supabase token checked against the project on every post (ADR 0056 d2) | `e2e/setup-wizard.spec.ts` (wrong and foreign token refused, nothing changed) | Pass (M5 converge US1); hosted run #157. The scoped token needs more permissions than D2 named (V2, ADR 0056) |
| M5-T2 | Setup re-run after the lock | 4.1.1, 1.14.6 | `setup_locked()` read first, 404, fail closed; claim and lock in one transaction | `200_setup.test.sql`; race row `two_setup_claims`; `e2e/setup-wizard.spec.ts`; SiegeKit R5 `ffuf` | pgTAP, race and E2E pass (M5 converge US5, US6); hosted 404 after the claim (#157). SiegeKit half not run: `ffuf` was not installed on the R5 machine and SiegeKit has no `/setup` access-control check (M5.md R5) |
| M5-T3 | Token or SMTP password leaks via logs, cookies, responses | 7.1.1, 8.3.4 | Never stored or echoed; status-only logs | `e2e/setup-wizard.spec.ts` (responses, cookies, server log) | Pass (M5 converge US1) |
| M5-T4 | Token sent to a host the attacker picks | 9.2.1, 12.6.1 | Base URL fixed; override only https or loopback | `e2e/setup-client.spec.ts` (URL rule) | Pass (M5 converge D2) |
| M5-T5 | SQL injection through the wizard's email field | 5.3.4 | `parameters` only, fixed statements (V1) | `e2e/setup-wizard.spec.ts` (hostile email); code review | E2E pass against the fake Management API. V1 (the real query endpoint honouring placeholders) is unverified: not measured on its own (M5 converge V1) |
| M5-T6 | Server used as a relay to guess tokens | 2.2.1, 11.1.4 | Rule `setup`, 10 per 10 minutes per IP | `e2e/setup-wizard.spec.ts` (11th post limited) | Pass, with a recorded change: before a key hash exists the limiter cannot count and the wizard goes on and logs (ADR 0056 d7; M5 converge D8) |
| M5-T7 | Wrong Auth settings (weak passwords, shared mailer, bad site URL) | 2.1.1, 2.5.1 | One PATCH with fixed values; claim refused until read-back matches | `e2e/setup-wizard.spec.ts` (body equals D4); hosted read-back (V5) | Pass (M5 converge D4; V5 measured on `porchlet-throwaway`, #157) |
| M5-T9 | Orphan script deletes a live file | 8.3.2 | Only paths with no row, older than 24 h; dry run by default | `scripts/ci/orphan-objects/test-orphan-objects.sh` | Pass on the local stack (CI). Not run on a hosted project (M5 converge V3, named gap) |
| M5-T10 | Outage pages leak internals | 7.4.1 | Fixed 503 page, cause in the server log only | `e2e/unavailable.spec.ts` (closed port) | Pass for network errors and 5xx. The paused-project answer was not measured (V4, named gap) |
| M5-T11 | Health URL leaks data | 1.14.6 | Body is one fixed word | `e2e/health.spec.ts` | Pass (M5 converge US11) |

## M7. The Porch light front end

"CI" here is `main` at `93b9aeb` (read 2026-12-30): every check run passed, `DCO sign-off` was skipped on that commit.

| ID | Threat | ASVS 5.0.0 | Control | Check | Latest result |
|---|---|---|---|---|---|
| M7-T1 | A preview shows a file to someone outside the workspace | 8.2.2 | The download route and its RLS read; a hidden row answers 404 | `e2e/previews.spec.ts` | Pass (CI) |
| M7-T2 | An uploaded picture runs script in Porchlet's origin | 3.2.1, 5.3.1 | Four image types, `nosniff`, sandbox policy, shown only in `<img>` | `e2e/previews.spec.ts`, `e2e/hostile-names.spec.ts`, `e2e/files.spec.ts` | Pass (CI) |
| M7-T3 | A client swaps the picture so that something else gets approved | 8.2.1 | `add_file` takes a picture from an owner only; `start_delete` judges a picture by its file's uploader | `302_previews.test.sql` | Pass (CI) |
| M7-T4 | Pictures get round the quota or leave bytes behind | 5.2.1 | A picture is a `files` row under the same limits; pictures are deleted first | `302_previews.test.sql`; `supabase/tests/race/302_previews.sh` | Pass (CI) |
| M7-T5 | The new look weakens the security policy | 3.4.3 | Policy unchanged; lint rule on `style` | `e2e/csp.spec.ts`, `scripts/ci/page-weight/test.py` | Pass (CI) |
| M7-T6 | A page frame or a shared link names a workspace, project or person | 14.2.1, 14.3.2 | A frame holds only what the page on screen shows; one description for every page | `e2e/look.spec.ts`; frame: read in `nav-frame.tsx` | Pass (CI) |
| M7-T7 | The split leaves an owner-only page open to a client | 8.2.1 | Each page checks the role; RLS and the functions decide again | `e2e/workspace-pages.spec.ts` | Pass (CI) |
| M7-T8 | An answer shown before the server replies hides a refusal | 2.2.2 | The server decides; a refusal brings the file back with its message | `e2e/instant.spec.ts` | Pass (CI) |
| M7-T9 | A small copy shows something else than its file, or gets round the upload limits | 8.2.1, 5.2.1 | Owner only, one per image, 100 KB, inside the quota; the review page never uses it | `302_previews.test.sql`, `e2e/previews.spec.ts` | Pass (CI) |
| M7-T10 | A small copy is still in the browser after the session ended | 14.3.1, 14.3.2 | `no-store` on every file; pictures are kept in the open tab only | `e2e/previews.spec.ts`, `e2e/workspace-pages.spec.ts` | Pass (CI) |

## Merged rows

| Kept row | Merged from |
|---|---|
| M0-T2 | M2-T10, M3-T12 |
| M1-A3 | M2-T14, M3-T13, M5-T8 |
| M1-P8 | M2-T15, M3-T15 |
| M2-T11 | M3-T4 |
| M4-T1 | M2-T17, M3-T16 |

Ten rows were merged into five kept rows, so 101 rows read give 91. The tables above hold M0 8, M1 26 (P 11, A 15), M2 14, M3 11, M4 12, M5 10 and M7 10.

## M3 rows of the first model with no successor

M3.md section 4 (the plan as first approved) was replaced by the section 19 model when storage became server-only (ADR 0036). Most of its rows were rewritten and are in the M3 table above under their new wording (T1 to T3, T6 to T11, T13 to T16; the old T4 and T5 became the final T4 and T5). Three had no equivalent after the change, so they have no row and no check:

| First-model row | Why it has no row now |
|---|---|
| T5 (part) storage filled by uploads never registered (slot cap, orphan cleanup) | No slots or unregistered uploads exist; the final T5 covers the cap, quota and rate. An object left by a late store is the final T14 (assumption I4, a named gap) |
| T12 signed download link leaks | No signed links; downloads stream from a route |
| T14 wider CSP `connect-src` | No change to the CSP: the browser never talks to Storage (spec #48 D12) |

## Not run, or only in part

- M2-T16: no check exists (accepted gap).
- M4-T4: SiegeKit `code-limit` did not run (R4, R5); the E2E check passed.
- M5-T2: SiegeKit `ffuf` and a `/setup` check did not run (R5); the E2E and hand checks passed.
- M5-T5: V1 (placeholders in the real query endpoint) not measured on its own.
- M3-T8, M4-T12: hosted check in Firefox and WebKit not run for the file-type refusal and download headers; Netlify not run for any row.
- M3-T14: ADR 0036 assumption I4 and a 60 s hosted store untested.
- M2-T6: Vercel shows a request's query in its runtime logs ("Search Params", vercel.com/docs/logs/runtime, read 2026-12-28), so the operator's team can see an unused invite link. It works only for the invited address, for 7 days, once.
- M0-T3: Dependabot alert triage (M6 D16) and the failing non-required Registry signatures check are not resolved in this file.
- Every row marked "Pass (CI)" rests on the milestone doc's record and the CI on `main`; no check was re-run for this file.
