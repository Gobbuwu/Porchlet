# Architecture Decision Records

One file per decision: `NNNN-short-title.md` with Status, Context, Options (with measurements where there was a real choice), Decision and Consequences. A decision that changes gets a new ADR that supersedes the old one; old ADRs are not rewritten.

| ADR | Decision | Status |
|---|---|---|
| [0001](0001-supabase-over-firebase.md) | Supabase over Firebase | Accepted |
| [0002](0002-frontend-stack-nextjs.md) | Frontend stack: Next.js | Accepted |
| [0003](0003-licence-mit.md) | Licence: MIT | Accepted |
| [0004](0004-rls-is-the-only-gate.md) | Browser talks to Supabase directly; RLS is the only gate | Accepted |
| [0005](0005-secret-key-two-server-routes.md) | Secret key used in two server routes only | Accepted (amended by 0036) |
| [0006](0006-inserts-through-security-definer-rpcs.md) | Workspaces, memberships and invitations are created only through security definer functions | Accepted |
| [0011](0011-owasp-asvs-level-2.md) | Secure-coding standard: OWASP ASVS 5.0.0 Level 2 | Accepted |
| [0012](0012-ci-pipeline.md) | CI pipeline: jobs, tools and lockdown | Accepted |
| [0013](0013-security-headers.md) | Security response headers | Accepted |
| [0014](0014-server-side-auth.md) | Auth on the server, HttpOnly session cookies, nonce CSP | Accepted |
| [0015](0015-own-auth-rate-limiter.md) | Porchlet counts auth attempts per visitor IP in Postgres | Accepted (amended by 0022) |
| [0016](0016-held-back-dependency-majors.md) | Hold back @types/node and TypeScript majors; take ESLint 10 | Accepted |
| [0017](0017-rls-on-private-tables.md) | Row level security on every private table, with no policies | Accepted |
| [0018](0018-native-form-posts-redirect-with-message.md) | Native form posts get their message through a redirect | Accepted (amended by 0037) |
| [0019](0019-common-and-breached-password-check.md) | New passwords are checked against a bundled common list and Pwned Passwords | Accepted |
| [0020](0020-session-limits-in-the-database.md) | Session lifetime limits set in the database | Accepted |
| [0021](0021-password-length-and-login-check.md) | Password length checked like Supabase counts it; passwords checked again at every login | Accepted |
| [0022](0022-atomic-rate-limit-take.md) | The auth limiter checks and counts an attempt in one atomic step | Accepted |
| [0023](0023-current-password-to-change-it.md) | A password change asks for the current password; a reset link's session must save a new one | Accepted |
| [0024](0024-invite-delivery.md) | Invites: Supabase's invite email, a link to copy, accept on POST, unused invited accounts deleted on withdrawal and expiry | Accepted |
| [0025](0025-workspace-pages-and-forms.md) | Workspace pages: an admin-only "Create workspace", per-form messages, redirect on success, a 200 not-found page for strangers | Accepted (amended by 0037) |
| [0026](0026-withdraw-only-unaccepted-invitations.md) | Owners can withdraw only invitations not yet accepted | Accepted |
| [0027](0027-password-chosen-after-confirmation.md) | Sign-up asks only for the email; the password is chosen after the address is confirmed | Accepted |
| [0028](0028-reserve-supabase-ports-in-ci.md) | CI reserves the local Supabase ports before starting the stack | Superseded by 0030 |
| [0029](0029-visitor-ip-and-https-behind-netlify.md) | The proxy reads the visitor IP behind the first host and signs it, and also reads HTTPS from its URL | Accepted |
| [0030](0030-supabase-ports-below-ephemeral-range.md) | The local Supabase ports sit below the ephemeral port range | Accepted |
| [0031](0031-keep-clear-unconfirmed-signup.md) | `clear_unconfirmed_signup` stays as a second layer after ADR 0027 | Accepted |
| [0032](0032-port-check-fails-closed.md) | The Supabase port check fails closed | Accepted |
| [0033](0033-storage-design.md) | File storage: signed upload links, upload slots, registered-only reads (PR #42, never on `main`) | Superseded by 0036 |
| [0034](0034-accepted-file-types.md) | Accepted file types: an allowlist without SVG, HTML, XHTML or XML | Accepted |
| [0035](0035-upload-quarantine-bucket.md) | Uploads land in a quarantine bucket; only the server writes the files bucket (PR #42, never on `main`) | Superseded by 0036 |
| [0036](0036-server-only-storage.md) | Server-only storage: only Porchlet's server touches Storage; files up to 4 MiB | Accepted |
| [0037](0037-form-answer-module.md) | One module owns the form answer, from a Server Action's outcome to the page | Accepted |
| [0038](0038-catalog-gates-for-definer-and-writer-grants.md) | Catalog gates: every function definer with an empty search_path; everything a write-time expression uses is usable by its writers | Accepted (amended by 0043) |
| [0039](0039-one-text-rule.md) | One rule for text people type: `private.valid_text` | Accepted (amended by 0046) |
| [0040](0040-security-fixes-skip-the-release-age-rule.md) | A security fix may take a release younger than 7 days, after a full diff review | Accepted |
| [0041](0041-generated-policy-write-matrix.md) | A generated write matrix tests every UPDATE and DELETE in `public` as outsiders | Accepted |
| [0042](0042-workspace-action-module.md) | One module runs every signed-in workspace write | Accepted |
| [0043](0043-no-write-routes-under-another-roles-privileges.md) | Gate B fails on writes that check table privileges as another role (views without `security_invoker`, rules) | Accepted |
| [0044](0044-lock-lint-and-race-matrix.md) | Writing functions lock what they check: a lock lint and a race matrix in CI | Accepted |
| [0045](0045-text-column-gate.md) | Every text column in `public` and `private` carries the text rule or a reviewed allowlist entry | Accepted |
| [0046](0046-text-rule-on-names-and-invitation-email.md) | The text rule on the names people type and the invitation email | Accepted |
| [0047](0047-migration-gate.md) | Migrations on main never change; a new migration's statements that write rows or run code carry `-- data-change: ADR NNNN` (allow-list) | Accepted |
| [0048](0048-e2e-clients-without-invitations.md) | E2E tests add clients with the local secret key, so only the invitation tests spend the admin's 20 invitations an hour | Accepted |
| [0049](0049-spec-driven-flow-tests-locked-first.md) | 9-step spec-driven flow under a constitution; tests merge in `locked/` folders before the code, CI proves each fails, the code PR moves them unchanged | Accepted |
| [0050](0050-totp-and-aal-rules.md) | TOTP through Supabase MFA; restrictive `mfa_ok()` on every table and definer function; owner checks need AAL2; 100 wrong codes a day | Accepted |
| [0051](0051-resend-invitation.md) | `resend_invitation` rotates the token; counts against the hourly limit | Accepted |
| [0052](0052-account-deletion.md) | `delete_account()` definer, references to the user set null; owners and the instance admin refused | Accepted |
| [0053](0053-mfa-challenge-limits.md) | The two-factor page: a day-long limiter window and a one-use guard for codes | Accepted |
| [0054](0054-settings-two-factor.md) | The settings page: a set-up in progress waits in a cookie, and owners are told to turn two-factor on | Accepted |
| [0055](0055-delete-account-details.md) | Deleting an account: `is distinct from` for null uploaders, accept_invitation's lock order, approvals unique instead of primary key | Accepted |
| [0056](0056-setup-wizard.md) | Setup wizard: a Supabase access token proves control; the server's key is hashed; claiming the admin locks setup | Accepted |
| [0057](0057-orphan-objects-script.md) | Objects with no row: operator script, dry run by default | Accepted |
| [0058](0058-unavailable-page-and-health.md) | 503 page when Supabase is unreachable; `/api/health` | Accepted |
| [0059](0059-release-artifacts.md) | Release artifacts: one build script, CycloneDX SBOM, checksums, GitHub attestations | Accepted |
| [0060](0060-release-documents.md) | Release documents: guide, settings, SECURITY.md, legal files, rebuilt requirements and security mapping | Accepted |
| [0061](0061-personal-data-retention.md) | Personal data retention: counters leave with the account, expired invitations after 30 days | Accepted |
| [0062](0062-asvs-403-password-and-session-limits.md) | ASVS 4.0.3 L2 alignment: 12-character passwords, 12-hour absolute sessions, idle limit kept at 2 hours (deviation) | Accepted |
| [0063](0063-service-role-grants-explicit.md) | service_role gets explicit grants for secret-key REST reads | Accepted |
| [0064](0064-no-lawyer-review-for-1-0.md) | No lawyer review is required while Porchlet is free and non-commercial | Accepted |
| [0065](0065-repeat-mistakes-become-checks.md) | A mistake that could happen again becomes a check | Accepted |
| [0066](0066-delete-workspace.md) | An owner deletes a workspace, files first | Accepted |
| [0067](0067-service-role-default-privileges.md) | service_role gets nothing by default, checked by a catalog test | Accepted |
| [0068](0068-backup-and-restore.md) | Backup and restore: two operator scripts | Accepted |
| [0069](0069-account-sessions.md) | Sessions on the Settings page, and one password prompt for account protection | Accepted |
| [0070](0070-security-log.md) | A security log on the server's output, and the names a new password can't contain | Accepted |
| [0071](0071-asvs-5-level-2-list.md) | One ASVS version, 5.0.0; every Level 2 requirement listed; the accepted deviations | Accepted |
| [0072](0072-recorded-identity-checks.md) | The database holds account changes to a password check the server recorded | Accepted |
| [0073](0073-porch-light-look.md) | The Porch light look: dark only, two typefaces, a lamp as the only accent | Accepted |
| [0074](0074-file-previews.md) | File previews: images show themselves, an owner can add a picture to the rest | Accepted |
| [0075](0075-instant-pages-and-movement.md) | Pages answer a click at once; movement comes from the browser | Accepted |

ADRs 0007-0010 are written when their milestone starts (see the M0 doc).
