# Settings

What a Porchlet instance reads from its environment, and what it needs in Supabase. [docs/setup.md](setup.md) says when to set each one. `scripts/ci/settings-doc/check.py` fails CI when an env var read by `src/` is missing from the first table below or from [`.env.example`](../.env.example) ([ADR 0060](adr/0060-release-documents.md) decision 3).

## Environment variables

Set these on your host (Vercel: Project, Settings, Environment Variables), for Production. "Read in" names the main file; `NEXT_PUBLIC_*` values are sent to the browser, so put no secret in them.

| Name | Required | Read in | Meaning | Allowed values / default |
|---|---|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | yes | `src/lib/supabase/config.ts`, `src/lib/supabase/admin.ts`, `src/lib/setup/index.ts` | The Supabase project's API URL. Public. The setup wizard also takes the project ref from its host. | `https://<ref>.supabase.co` (Supabase dashboard, Project Settings, API). No default |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | yes | `src/lib/supabase/config.ts` | The project's publishable key. Public by design: Row Level Security protects the data ([ADR 0004](adr/0004-rls-is-the-only-gate.md)). | A `sb_publishable_...` key (dashboard, Project Settings, API Keys). No default |
| `SUPABASE_SECRET_KEY` | yes | `src/lib/supabase/admin.ts` | The project's secret key, server only. Used to send invitation emails and to store, fetch and remove files in the private bucket ([ADR 0005](adr/0005-secret-key-two-server-routes.md), [0024](adr/0024-invite-delivery.md), [0036](adr/0036-server-only-storage.md)). Never prefix it with `NEXT_PUBLIC_`. | A `sb_secret_...` key (dashboard, Project Settings, API Keys). No default |
| `SITE_URL` | yes | `src/lib/invites.ts`, `src/lib/setup/server-values.ts` | This site's own origin, for invite links and for the Auth settings the wizard writes. Never taken from the request. | `https://host[:port]` with no path, or `http://` on loopback for local runs. No default (invites fail closed without it) |
| `RATE_LIMIT_KEY` | yes | `src/lib/auth/rate-limit.ts`, `src/lib/visitor-ip.ts`, `src/proxy.ts`, `src/lib/setup/server-values.ts` | Secret that lets the server count sign-in attempts per visitor IP in Postgres ([ADR 0015](adr/0015-own-auth-rate-limiter.md)). The wizard stores its SHA-256 in the database; the key itself never leaves the server. Without it, sign-in, sign-up and other limited forms refuse every attempt. | At least 32 characters. Generate with `openssl rand -base64 48`. To change it: the wizard's Configure before Claim, [operations.md](operations.md) ("Replace the rate-limit key") after. No default |
| `TRUSTED_PROXY_HOPS` | no | `src/lib/visitor-ip.ts`, `src/lib/setup/server-values.ts` | How many hosts in front of the app's proxy append their own entry to `X-Forwarded-For`; the visitor's IP is the entry that many places from the end ([ADR 0029](adr/0029-visitor-ip-and-https-behind-netlify.md)). Too low: visitors share rate limits. Too high: a visitor can choose their own. | A whole number from 1 to 10. Default 1 (right for Vercel and Netlify). An invalid value makes the limits refuse every attempt and the wizard refuse with `proxy-hops-invalid` |
| `BREACHED_PASSWORD_CHECK` | no | `src/lib/auth/password-check.ts` | Whether new passwords are also checked against Have I Been Pwned's range API ([ADR 0019](adr/0019-common-and-breached-password-check.md)); only 5 hex characters of the password's SHA-1 are sent. The bundled common-password list is always checked. | `off` turns the online check off; anything else, or unset, leaves it on. Default on |
| `SUPABASE_PROJECT_REF` | no | `src/lib/setup/index.ts` | The project reference the setup wizard uses. Needed only when `NEXT_PUBLIC_SUPABASE_URL` is not `<ref>.supabase.co` (a custom domain); wins when set ([ADR 0056](adr/0056-setup-wizard.md)). | 1 to 64 characters of `a-z` and `0-9`. Default: the first label of the host of `NEXT_PUBLIC_SUPABASE_URL` |
| `SUPABASE_MANAGEMENT_API_URL` | no | `src/lib/setup/index.ts` | Base URL of the Supabase Management API for the wizard. For the tests' fake API only; leave it unset. | An `https:` URL, or `http:` on loopback. Default `https://api.supabase.com` |

Framework variables the app also reads (`NODE_ENV`, `NEXT_RUNTIME`) are set by Next.js and your host. Do not set them yourself.

## Test, development and script-only variables

The app does not read these. They steer the test suites and the maintenance scripts, and are not set on a deployed instance. Reading them in `src/` would put them in the table above (the check enforces it).

| Name | Used by | Meaning |
|---|---|---|
| `PW_CHROMIUM_PATH` | `playwright.config.ts`, `scripts/siegekit/`, `scripts/measure/hosted-upload.mjs` | Path of a preinstalled Chromium for Playwright when the browsers cannot be downloaded |
| `CI` | `playwright.config.ts` | Set by CI; Playwright runs in its CI mode |
| `E2E_ADMIN_TOTP_SECRET`, `E2E_ADMIN_TOTP_FACTOR` | `e2e/support/admin-mfa.ts` | The E2E admin's TOTP secret and factor id, written by `scripts/e2e/make-admin.sh` |
| `E2E_DB_URL` | `e2e/support/pg-wire.ts` | Database URL for E2E setup queries (default: the local stack) |
| `MAILPIT_URL` | `e2e/support/mail.ts` | Local mail catcher's URL (default: the local stack's) |
| `FAULT_LOG` | `e2e/support/fail-verify.cjs` | File the E2E fault-injection helper appends to |
| `M3_BYPASS`, `M3_CHANNEL`, `M3_REPEATS`, `M3_SIZES` | `scripts/measure/hosted-upload.mjs` | Settings of the hosted upload measurement (M3) |
| `R2_OUT`, `R3_OUT` | `scripts/siegekit/r2-record.spec.ts`, `r3-record.spec.ts` | Output folders of the SiegeKit milestone runs |
| `SK_REV`, `SK_GO`, `OUT`, `HOSTED_URL`, `HOSTED_KEY` | `scripts/siegekit/r2-run.sh`, `r3-run.sh` | SiegeKit revision, Go version, output folder, and the hosted target for run R3 |
| `SUPABASE_URL`, `SUPABASE_SECRET_KEY` | `scripts/ops/orphan-objects.mjs` | Project URL and secret key for the orphan-objects script ([docs/operations.md](operations.md)); the script sends the key only to `https:` or loopback |
| `PGCONNECT_TIMEOUT` | `scripts/ops/pending-migrations.sh` | Connection timeout in seconds (default 10) |
| `PLAYWRIGHT_IMAGE` | `scripts/ci/in-playwright-image.sh` | Digest-pinned Playwright image CI runs the browsers in |
| `DCO_EXEMPT_EMAIL`, `PW_RUN`, `GITHUB_STEP_SUMMARY` | `scripts/ci/` | CI helper inputs |

## Supabase settings

Supabase Auth must hold these values. The setup wizard's Configure step writes them in one request to the Management API ([ADR 0056](adr/0056-setup-wizard.md) decision 4, [spec #147](https://github.com/Gobbuwu/porchlet/issues/147) D4; code in `src/lib/setup/auth-config.ts`), and Claim refuses until a read-back shows them. `supabase/config.toml` holds the same values for the local stack. Nothing here is typed by hand on a hosted project.

| Management API field | `config.toml` name | Value | Why |
|---|---|---|---|
| `site_url` | `auth.site_url` | your `SITE_URL` | Links in Auth emails point at your site |
| `uri_allow_list` | `auth.additional_redirect_urls` | `<SITE_URL>/**` | Redirects only to your site |
| `password_min_length` | `auth.minimum_password_length` | `12` | Password rule |
| `security_update_password_require_current_password` | `auth.email.require_current_password` | `true` | Changing a password needs the current one |
| `rate_limit_token_refresh` | `auth.rate_limit.token_refresh` | `150` | Token refresh rate limit (Supabase Auth) |
| `rate_limit_email_sent` | `auth.rate_limit.email_sent` (unused locally: local Auth has no hourly email limit) | `30`; Check accepts more | Auth emails an hour across the project. SMTP set through the Management API keeps Supabase's built-in limit until this is set ([auth-smtp](https://supabase.com/docs/guides/auth/auth-smtp), #244). Raise it in the dashboard, Authentication, Rate Limits; running Configure again (possible only before Claim) sets it back to 30 |
| `mailer_autoconfirm` | `auth.email.enable_confirmations` (inverse) | `false` (so confirmation is on) | Sign-up needs a confirmed email |
| `external_email_enabled` | `auth.email.enabled` | `true` | Email sign-in on |
| `mfa_totp_enroll_enabled`, `mfa_totp_verify_enabled` | `auth.mfa.totp.enroll_enabled`, `auth.mfa.totp.verify_enabled` | `true`, `true` | Authenticator-app two-factor ([ADR 0050](adr/0050-totp-and-aal-rules.md)) |
| `mailer_secure_email_change_enabled` | `auth.email.double_confirm_changes` | `true` | An email change needs a click in both mailboxes |
| `mailer_otp_exp` | `auth.email.otp_expiry` | `600` | Confirmation, reset and invite links from Supabase Auth live 10 minutes |
| `external_anonymous_users_enabled` | `auth.enable_anonymous_sign_ins` | `false` | No accounts without an email |
| `security_manual_linking_enabled` | `auth.enable_manual_linking` | `false` | Porchlet has one way to sign in |
| `jwt_exp` | `auth.jwt_expiry` | `3600` | An access token lives 1 hour; the session limits build on it ([ADR 0020](adr/0020-session-limits-in-the-database.md)) |
| `refresh_token_rotation_enabled`, `security_refresh_token_reuse_interval` | `auth.enable_refresh_token_rotation`, `auth.refresh_token_reuse_interval` | `true`, `10` | A refresh token works once, with 10 seconds for parallel requests |
| `mailer_subjects_confirmation`, `mailer_templates_confirmation_content` | `auth.email.template.confirmation` | subject and body of `supabase/templates/confirmation.html` | Links go to `/auth/confirm` on your site |
| `mailer_subjects_recovery`, `mailer_templates_recovery_content` | `auth.email.template.recovery` | subject and body of `supabase/templates/recovery.html` | Same |
| `mailer_subjects_invite`, `mailer_templates_invite_content` | `auth.email.template.invite` | subject and body of `supabase/templates/invite.html` | Same |
| `smtp_host`, `smtp_port`, `smtp_user`, `smtp_pass`, `smtp_admin_email`, `smtp_sender_name` | `auth.smtp.*` (not set in `config.toml`: the local stack uses its mail catcher) | your own SMTP server | Supabase's shared mailer is not used; all six are required |

The wizard also stores the SHA-256 of `RATE_LIMIT_KEY` in the database (`private.setup_store_key_hash`). The database needs every migration in `supabase/migrations` (`npx supabase db push`); the wizard's Check lists any that are missing.
