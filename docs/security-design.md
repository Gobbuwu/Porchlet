# Security design

The rules Porchlet's code is checked against: what ASVS 5.0.0 Level 2 asks an application to write down ([ADR 0071](adr/0071-asvs-5-level-2-list.md)). The reasons are in the linked ADRs. Threats and their checks are in [security-mapping.md](security-mapping.md), each requirement in [asvs-level-2.md](asvs-level-2.md).

## Who may do what

The database decides, through Row Level Security and functions ([ADR 0004](adr/0004-rls-is-the-only-gate.md), [0006](adr/0006-inserts-through-security-definer-rpcs.md)). Pages only hide what it would refuse. "Owner" and "client" are roles in one workspace; no role reaches another workspace.

| Data | Owner | Client | Instance admin | Signed out |
|---|---|---|---|---|
| Workspace | Read, rename, delete with its name typed in | Read | Creates workspaces, and owns those | Nothing |
| Members and their display names | Read, remove a client | Read, leave | Nothing extra | Nothing |
| Members' email addresses | Read | Never | Nothing extra | Nothing |
| Invitations | Read, create, resend, withdraw | Accept one's own | Nothing extra | Nothing |
| Projects | Read, create, rename, archive, delete an empty one | Read | Nothing extra | Nothing |
| Files | Read, add deliverables, delete any | Read, add uploads, delete one's own uploads | Nothing extra | Nothing |
| Approvals | Read | Read, set one's own on a deliverable | Nothing extra | Nothing |
| Own profile, sessions, account | Read, change, end, delete (an owner deletes the workspaces first) | Same | Same, but can't be deleted | Nothing |
| Setup | - | - | Claims it once with a Supabase access token | The same page, until it locks |

- **Fields.** Nobody can write ids, owners, paths, timestamps, roles or states: no write grant covers those columns, and functions set them. Client uploads and deliverables differ by `kind`, which the function sets from the caller's role.
- **Second factor.** An owner's changes need a session that passed it. Anyone who turned it on needs it for every read ([ADR 0050](adr/0050-totp-and-aal-rules.md)).
- **Ended sessions** read and change nothing ([ADR 0069](adr/0069-account-sessions.md)).

## Ways to sign in

| Way | Strength | Limits and controls |
|---|---|---|
| Email and password | One factor | Password rules below; failure limits; one message for every failure |
| Authenticator code after a password or emailed link | Second factor | A code works once; 100 wrong codes a day per account ([ADR 0053](adr/0053-mfa-challenge-limits.md)) |
| Emailed link (sign-up, invitation, reset) | One factor, only to choose a password | One use, 10 minutes, taken on a button press and not on opening; the second factor still applies ([ADR 0023](adr/0023-current-password-to-change-it.md), [0027](adr/0027-password-chosen-after-confirmation.md)) |
| Supabase access token on `/setup` | The operator's own | Checked against the project on every post, never stored; the page locks for good after Claim ([ADR 0056](adr/0056-setup-wizard.md)) |

There is no other way: phone, OAuth, SAML, passkey, anonymous and one-time-code sign-in are off. The settings page asks for the current password again before changing it, adding an authenticator, ending sessions or deleting the account, and the database makes those changes only after such a check ([ADR 0072](adr/0072-recorded-identity-checks.md)).

**Passwords**: 12 characters to 72 bytes, any characters, no composition rules, no forced rotation. Refused: common ones ([bundled list](adr/0019-common-and-breached-password-check.md)), breached ones (Have I Been Pwned), and those containing "porchlet" or the name part of the account's address ([ADR 0070](adr/0070-security-log.md)).

## Sessions

- They end after 12 hours, or 1 to 2 hours without activity ([ADR 0020](adr/0020-session-limits-in-the-database.md), [0062](adr/0062-asvs-403-password-and-session-limits.md)).
- **No limit on how many an account has at once.** People use a phone and a computer together, and a limit would sign one out without a security gain. They can see and end them on `/settings`; the operator can end any ([operations.md](operations.md#end-sessions)).
- A password change ends the account's other sessions. Porchlet takes no sign-in from another system, so there are no shared session rules.

## Input rules and limits

The database enforces each one; forms repeat them for the person's sake.

| Input | Rule |
|---|---|
| Any text | No control characters, no direction overrides, no hidden tags, nothing invisible at either end ([ADR 0039](adr/0039-one-text-rule.md)) |
| Display name, workspace name, project name | Up to 80, 1 to 80, 1 to 120 characters |
| Email address | 3 to 254 characters, lower case, checked by Supabase Auth |
| Approval | `approved` or `changes_requested`, comment up to 2,000 characters |
| File name | 1 to 255 characters |
| File | 4 MiB, one of the listed types ([ADR 0034](adr/0034-accepted-file-types.md)) |
| Ids | UUIDs; an unknown one gets the same answer as a forbidden one |

**Combined rules**: a file's project must be in the file's workspace; an approval must be on a stored deliverable in an active project, by a client of that workspace; an invitation is accepted by the confirmed address it was sent to; a deleted workspace's name must match what was typed.

| Limit | Value | Per |
|---|---|---|
| Failed sign-ins and password prompts | 5, and 20 over all accounts, in 10 minutes | Visitor address |
| Wrong second-factor codes | 100 a day | Account |
| Sign-ups, new passwords, setup posts | 10 in 10 minutes | Visitor address |
| Reset emails | 5 in 10 minutes | Visitor address |
| Emailed links opened | 20 in 10 minutes | Visitor address |
| Invitations sent | 20 an hour | Account |
| Open invitations | 20 | Workspace |
| Uploads | 30 an hour | Account |
| Stored files | 200 MB | Workspace |
| Auth emails | 30 an hour | Instance ([settings.md](settings.md#supabase-settings)) |

## Work that costs the server most

| Work | What keeps it in bounds |
|---|---|
| Uploads and downloads, which stream through the app | 4 MiB a file, the upload limits above, 60 seconds to store or fetch |
| Password hashing in Supabase Auth | The sign-in, sign-up and new-password limits |
| Emails | The reset, sign-up and invitation limits, and the hourly limit per instance |
| The breached-password lookup | 2 seconds; without an answer the bundled list decides ([ADR 0019](adr/0019-common-and-breached-password-check.md)) |
| Long lists | The API returns at most 1,000 rows; see [design scale](operations.md#design-scale) |
| Deleting a workspace | Files go first, in steps that can be repeated ([ADR 0066](adr/0066-delete-workspace.md)) |

## Who the app talks to

| To | Why | Address from |
|---|---|---|
| The Supabase project (HTTPS) | Data, sign-in, files | `NEXT_PUBLIC_SUPABASE_URL` |
| `api.supabase.com` | Setup only | Fixed; the override takes `https:` or this computer |
| `api.pwnedpasswords.com` | The first 5 characters of a password's SHA-1 | Fixed; can be turned off |

Supabase sends the emails through the operator's SMTP server. The browser talks only to Porchlet. Nobody can give the app an address to open, and its requests refuse redirects (`e2e/outgoing-requests.spec.ts`).

## Keys and algorithms

| Key | Used for | Kept in | Read by | Change it |
|---|---|---|---|---|
| `SUPABASE_SECRET_KEY` | Invitation emails and stored files | The host's environment variables | `src/lib/supabase/admin.ts` only (CI check) | Make a new one in Supabase, set it, delete the old one |
| `RATE_LIMIT_KEY` | Proving to the database that a count comes from the app; signing the visitor's address (HMAC-SHA-256) | The host; only its SHA-256 is in the database | The app's server | [Replace the rate-limit key](operations.md#replace-the-rate-limit-key) |
| Publishable key | Naming the project; public | The host | Anyone | As the secret key |
| Token signing key | Session tokens | Supabase; the app reads the public half | Supabase Auth | Supabase dashboard, JWT keys |
| TLS certificates | HTTPS | The host and Supabase | - | Renewed by them |
| SMTP password | Emails | Supabase | Supabase Auth | At the mail provider, then in Supabase |

**When:** at once if a key may have been seen by someone else, or when somebody who could read it leaves; otherwise once a year. Keys are never in the repository, logs or browser code, and CI looks for them in all three.

| Use | Algorithm |
|---|---|
| Passwords | bcrypt, cost 10 (Supabase Auth) |
| Session tokens | ES256 on projects with signing keys, HS256 on older ones |
| Invitation tokens | 32 random bytes; stored as SHA-256 |
| Authenticator codes | TOTP (RFC 6238, HMAC-SHA-1, 6 digits, 30 seconds) |
| Page nonces | 16 random bytes |
| Breached-password lookup | SHA-1, because that service is indexed by it; it protects nothing here |

All of it comes from Node.js, Web Crypto, PostgreSQL and Supabase Auth; Porchlet has no cipher of its own. Nothing Porchlet stores depends on a post-quantum choice: a new algorithm arrives with those components.

## Data and how it is protected

| Level | What | Rules |
|---|---|---|
| Secret | Passwords, tokens, authenticator secrets, the keys above | Hashed where that is possible, never logged, never in a page or address except the one-use links above, never cached |
| Private | Files, file names, comments, project and workspace names, email addresses, display names | HTTPS, only to members (table above), `no-store` pages, not in logs (accounts appear as an id or a hash), kept and deleted as [data-inventory.md](legal/data-inventory.md) says |
| Internal | Error codes, counts, the security log | Read by the operator only |
| Public | The code, the publishable key, `/api/health` | None |

Supabase encrypts its disks. Porchlet doesn't encrypt files again: its server has to read them, so its key would sit next to the ones it already holds.

## Dependencies

- Versions are pinned exactly, come from the npm registry, and are at least 7 days old when added; each release carries an SBOM ([ADR 0059](adr/0059-release-artifacts.md)).
- **A known vulnerability in a component Porchlet ships is fixed, or recorded as not reachable, within:** critical 7 days, high 14, medium 30, low 90, counted from the day the advisory shows up here. Security updates skip the 7-day wait ([ADR 0040](adr/0040-security-fixes-skip-the-release-age-rule.md)).
- **Other updates**: Dependabot proposes them weekly; they are merged or held back with a reason ([ADR 0016](adr/0016-held-back-dependency-majors.md)) within 30 days.
