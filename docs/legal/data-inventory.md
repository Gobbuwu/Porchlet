# Personal data inventory

> Status: not reviewed by a lawyer; no review is planned while Porchlet is free and non-commercial (ADR 0064). This is a technical inventory, not legal advice.

What personal data a Porchlet instance stores, where, who can read it, how long it stays and how it is removed. Built from `supabase/migrations/*.sql` and `src/` at commit `75ac5fd` (main, 2026-12-09). A row marked "unverified" was read from code or comments but not measured on a running instance. Operators use it to write their own privacy policy (`privacy-policy-template.md`).

The Porchlet project runs no instance and receives none of this data (see `review-packet.md`). Each operator is the controller of their instance.

## 1. Tables and columns holding personal data

"Members" means members of the workspace (owner or client). RLS is `supabase/migrations/20261125010000_workspaces.sql` unless another file is named. Since `20261206010000_aal_rules.sql`, a restrictive `*_mfa_ok` policy also applies to each table: a user with a verified two-factor device needs an AAL2 session.

| Table.column | Data | Purpose | Who can read it | Retention | Deletion path |
|---|---|---|---|---|---|
| `auth.users`: `email`, `encrypted_password` (hash), `phone` and `raw_user_meta_data` (Supabase columns; Porchlet sets neither), `created_at`, `last_sign_in_at`, `invited_at`, `email_confirmed_at` | Account identity | Sign-in, confirmation and reset emails | Not exposed to the API roles. Owners see members' emails through `public.list_workspace_members` (`20261206010000_aal_rules.sql` line 261), a definer function for owners only. The operator (project owner) reads everything in the dashboard | While the account exists | Self-service `public.delete_account()` (`20261206200000_delete_account.sql`; ADR 0052, 0055). Refused for a workspace owner, until they delete their workspaces, and for the instance admin. Unused invite accounts: see section 3 |
| `auth.identities`, `auth.sessions` (incl. `ip`, `user_agent`), `auth.refresh_tokens`, `auth.mfa_factors` (TOTP secret), `auth.mfa_challenges`, `auth.one_time_tokens`, `auth.audit_log_entries` (incl. IP) | Supabase Auth's own data. `20261124010000_session_limits.sql` comments confirm `ip` and `user_agent` on sessions | Sessions, two-factor, tokens | Operator only | Sessions: until they end. The IP stored is the app server's, not the visitor's, because the server calls Supabase Auth (ADR 0014). `auth.audit_log_entries` is filled only if the project writes audit logs to the database ([docs](https://supabase.com/docs/guides/auth/audit-logs)): no rows on a hosted test project, on by default on the local stack (2027-01-02). Supabase's own logs: 1 day on Free, 7 on Pro ([operations.md](../operations.md#logs)) | Sessions, identities, factors go by cascade when `auth.users` is deleted (ADR 0052, measured by `e2e/delete-account.spec.ts` for sessions). Audit log rows, where the project writes them, **stay and keep the email address** (measured on the local stack, 2027-01-02) |
| `public.profiles`: `id`, `display_name` (max 80), `created_at` | A name | Shown to co-members. `20261123010000_profiles.sql` | The user; co-members (`profiles_select_co_member`) | While the account exists. The user sets, changes or clears it on `/settings`; it starts empty | Cascade from `auth.users` |
| `public.workspaces`: `name`, `created_by`, `created_at` | A workspace name (may name a client or business); creator id | Workspace | Members | While kept | An owner deletes it with everything in it (`public.delete_workspace`, `20261228100000_delete_workspace.sql`, ADR 0066). `created_by` set null when the creator's account goes (ADR 0052) |
| `public.workspace_members`: `user_id`, `workspace_id`, `role`, `created_at` | Who belongs where | Access control | Members | While the account exists | Cascade on account deletion; an owner removes a client, a client leaves (`workspace_members_delete_owner_or_self`) |
| `public.invitations`: `email`, `token_hash` (SHA-256 of the link token), `invited_by`, `expires_at`, `accepted_at`, `created_at` | The invited person's email | Invite a client | The workspace's owners only (`invitations_select_owner`) | **Unaccepted rows are deleted by the hourly job 30 days after they expire** (`20261208000000_personal_data_retention.sql`, ADR 0061). Pending rows and accepted rows stay (an accepted row keeps the invited `email`; no job removes it). An owner may delete an unaccepted row (ADR 0026) | Owner revokes an unaccepted invitation. Account deletion sets `invited_by` null but **keeps the invited `email`** (ADR 0052 consequences, `20261206200000_delete_account.sql`). Accepted rows cannot be deleted by owners. An operator can delete rows in SQL |
| `public.projects`: `name`, `status` | Project names (may contain personal data the owner types) | Project | Members | While kept; archive only, plus owner delete policy `projects_delete_owner` (a project with files is blocked by the `files` foreign key, `on delete restrict`) | Owner |
| `public.files`: `name`, `content_type`, `size_bytes`, `uploaded_by`, `state`, `created_at`, `object_path`, `kind`, `preview_of` | File names (owner/client-typed text, may be personal) and who uploaded. An owner's preview picture and the small copy of a picture are rows of their own that point at their file ([ADR 0074](../adr/0074-file-previews.md)) | File sharing, `20261202010000_files.sql` | Members | While kept | Delete by the uploader or an owner (`start_delete`, `finish_delete`, `20261202030000_file_deletes.sql`), its pictures first (`20261230000000_previews.sql`). `uploaded_by` set null when the uploader's account goes (ADR 0052, 0055): the file stays |
| `public.approvals`: `client_id`, `decision`, `comment` (max 2000), `updated_at` | A client's decision and free-text comment | Approve deliverables. `20261205010000_approvals.sql` | Members of the file's workspace | While the file exists | Deleted with the file (cascade). `client_id` set null when the client's account goes; the decision and comment stay (ADR 0055) |
| `private.rate_limit_hits`: `bucket`, `at` | `bucket` = scope plus the visitor's **IP address in clear** (full IPv4, or the /64 network for IPv6) joined to a scope such as `login-fail:<first 32 hex of SHA-256(lowercased email)>` or `mfa-fail:<hash of user id>` (`src/lib/auth/rate-limit.ts`, `20261125000000_rate_limit_take.sql`). Email and user id appear only as truncated hashes | Brute-force limits | No API role (`revoke all`). Operator only | 1 day: `rate_limit_take` deletes rows older than a day (`20261206100000_rate_limit_day_window.sql`). The delete runs only when a later call happens, so on a quiet instance rows stay longer (seen on a hosted test project, 2027-01-02) | Opportunistic delete above; a released hit is deleted at once (`rate_limit_release`) |
| `private.invitation_sends`: `user_id`, `created_at` | Which account sent an invite, when | Hourly invite cap | Operator only | Rows older than an hour are deleted by the sender's next `create_invitation` or `resend_invitation` (`20261206110000_resend_invitation.sql`); an inactive sender's rows stay | Deleted by `delete_account` (`20261208000000_personal_data_retention.sql`, ADR 0061); the table has no foreign key, so the function deletes them itself |
| `private.file_uploads`: `user_id`, `created_at` | Which account uploaded, when | Hourly upload cap (`20261202020000_upload_limits.sql`) | Operator only | As above, cleaned by the same user's next `add_file` | Deleted by `delete_account`, as above |
| `private.identity_checks`: `user_id`, `session_id`, `checked_at` | That the account's password or code was just checked, in which session, when | Lets one change to how the account is protected through ([ADR 0072](../adr/0072-recorded-identity-checks.md)) | Operator only | One row per account, valid for a minute; the change that uses it deletes it, the next check replaces it | Deleted with the account |
| `private.instance`: `admin_user_id`, `setup_completed_at` | Id of the instance admin | Setup lock | Operator only | Life of the instance | Admin account cannot be deleted by `delete_account` |
| `private.rate_limit_key`, `private.session_limits` | No personal data (hash of a server key; limits) | | | | |

## 2. Storage

| Bucket | Content | Who can read | Retention | Deletion |
|---|---|---|---|---|
| `deliverables` (private, 4 MiB cap, type list from ADR 0034; `20261202010000_files.sql`, `20261202020000_upload_limits.sql`) | The bytes of every uploaded file, preview picture and small copy, at `workspace/project/file id`. Contents may be personal data | No login reaches Storage: only the server, with the secret key, after a `files` row read with the member's session (ADR 0036). Operator can read in the dashboard | While the `files` row exists | `finish_delete` after `start_delete` removes the row and the app removes the object. Objects with no row (an upload that landed late) stay until the operator runs `scripts/ops/orphan-objects.mjs --delete` (ADR 0057; dry run by default; objects older than 24 hours). Deleting an account does not delete the files it uploaded |

## 3. Automatic and manual clean-up

- Hourly job `porchlet-delete-unused-invited-users` (`pg_cron`, minute 17, `20261125030000_invite_cleanup.sql`) calls `private.delete_unused_invited_users()`: deletes accounts that an invite email created, never confirmed, never signed in, no password, whose invitations have all expired. It deletes the `auth.users` row. Since `20261208000000_personal_data_retention.sql` (ADR 0061) it also deletes unaccepted `invitations` rows that expired more than 30 days ago (the retention window; accepted rows stay). Revoking an unaccepted invitation does the same at once (trigger `invitations_after_delete`).
- Rate-limit and send-log pruning: see section 1.
- No job deletes inactive accounts, old files, old approvals or accepted invitations.

## 4. Cookies set by the app (all HttpOnly, SameSite, no Domain, Secure over HTTPS; `src/lib/supabase/config.ts` `hardenCookie`)

| Name (`__Host-` prefix over HTTPS) | Set in | Holds | Lifetime |
|---|---|---|---|
| `porchlet-auth` (split as `.0`, `.1` if large; also a `-code-verifier` cookie from `@supabase/ssr`) | `src/proxy.ts`, `src/lib/supabase/server.ts` | Supabase session (tokens) | Up to 400 days as cookie (`@supabase/ssr`, per a comment in `password-change-flag.ts`); the server-side session ends sooner: 12 hours absolute, 2 hours idle (`20261124010000_session_limits.sql`, `20261209000000_session_lifetime_12h.sql`) |
| `porchlet-password-change` | `src/lib/auth/password-change-flag.ts` | A session id | 400 days, cleared on password change or logout |
| `porchlet-mfa-enrol` | `src/lib/auth/mfa-enrol.ts` | The pending two-factor secret and QR grid while setting up | 10 minutes |
| `porchlet-new-invite` | `src/lib/invites.ts`, `src/app/w/actions.ts` | `<workspace id>.<invite token>` shown once to the owner | 5 minutes |

**Browser storage:** one `localStorage` entry, `porchlet-door` (`src/components/moves/doorway.tsx`): the time the long opening of the door last played, so that it plays once in 12 hours. No personal data; it is never sent to the server and stays until the browser's site data is cleared.

No analytics, advertising or third-party script cookies were found in `src/` (grep for `cookies`, `Set-Cookie`, `document.cookie`, `localStorage`, `sessionStorage` found only the above, 2026-12-30). Cookies that a host adds on its own are read in the hosted check of #361.

## 5. Application logs

The security log ([ADR 0070](../adr/0070-security-log.md)) holds personal data: the user's id, or for sign-in, sign-up and reset requests the first 32 hex characters of SHA-256 of the lower-case email address, with the time, the event and the reason. It is kept where the host keeps the app's output ([operations.md](../operations.md#logs) lists for how long), and deleting an account does not remove its lines.

The other `console.warn` and `console.error` lines in `src/` log error codes and status values, not email addresses, names, passwords or file contents (read by grep, 2026-12-09; not an audit of every line). The host keeps request logs (IP, path and its query, user agent) under its own rules: see [operations.md](../operations.md#logs). The setup wizard's Supabase access token is used once and not stored or logged (`docs/operations.md`).

## 6. Processors an operator uses

| Processor | What it holds | Notes |
|---|---|---|
| Supabase (database, Auth, Storage) | Everything in sections 1 and 2 | The operator's own project. Region and data-processing terms are the operator's choice and agreement. Logs: 1 day on Free, 7 on Pro. Backups and sub-processors: see that agreement |
| Host: Vercel (the setup guide's choice) or Netlify (supported, `docs/adr/0029-visitor-ip-and-https-behind-netlify.md`) | Request logs, the visitor IP in transit, server environment variables (including the Supabase secret key and `RATE_LIMIT_KEY`) | Vercel keeps runtime logs 1 hour on Hobby and 1 day on Pro ([docs](https://vercel.com/docs/logs/runtime)); Netlify keeps function logs at least 24 hours, and 7 days on some plans ([docs](https://docs.netlify.com/build/functions/logs/)) |
| SMTP provider (operator's choice; Porchlet does not use Supabase's shared mailer, `docs/operations.md`) | Recipient emails, message content (confirmation, invite, reset), delivery logs | Invite emails go through Supabase Auth and the operator's SMTP (ADR 0024) |
| Have I Been Pwned (Pwned Passwords range API, `api.pwnedpasswords.com`) | The first 5 hex characters of the SHA-1 of a new password (k-anonymity, padded response), plus the server's IP as the caller. No email or account id | `src/lib/auth/password-check.ts`. Off when `BREACHED_PASSWORD_CHECK=off`. HIBP keeps web server logs up to 31 days, in some cases with the caller's IP ([policy](https://haveibeenpwned.com/Privacy)) |

## 7. Not stored

No payment data, no phone numbers, no location, no analytics identifiers were found in the migrations or `src/`.
