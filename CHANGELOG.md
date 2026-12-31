# Changelog

All notable changes to Porchlet are recorded here. The format follows [Keep a Changelog 1.1.0](https://keepachangelog.com/en/1.1.0/), and the project uses [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Fixed

- On a client's review page, long names and messages no longer run into the lamp or push the file out of its frame, the wall fades into the page without an edge, and the answers line up (#350).
- "Log in" and "Verify" light up as soon as they are pressed, and logging in waits less: the server's checks after a right password run together (#352).

## [0.2.0] - 2026-12-31

A pre-release, with the new front end. Upgrade: apply migration `20261230000000_previews.sql` before you deploy (`docs/operations.md` "Upgrade").

### Added

- A new look, dark only: a drawn front door and login page, bordered cards and buttons, two typefaces served from your own site (ADR 0073).
- Images show themselves on the project page, and an owner can add a preview picture to a PDF, ZIP or other file; without one the page shows a cover with the file's name (ADR 0074).
- Clients review one waiting file at a time, with Approve and Request changes beside it, and links to the others.
- Owners see for each file what every client answered or who has yet to answer.
- Pages answer a click at once and move between each other; nothing moves with reduced motion on, and everything works without JavaScript (ADR 0075).
- A preview picture and description for shared links, which never name a workspace or project.

### Changed

- The workspace page is split into Projects, People and Settings. Projects hang as framed pictures.
- An owner's upload of an image also stores a small copy of it (at most 100 KB, counted towards the workspace's 200 MB).

### Fixed

- "Authenticator removed." always shows after you remove one.
- A project page shows every file, however many there are, and a large workspace shows every member's name (#343).

### Known gaps

- Not tried on a real phone or with a screen reader.
- The review page sends a picture whole: 4 MB takes about 23 seconds on slow 4G.
- SiegeKit has not replayed the new pages as other accounts, nor scanned a hosted deploy of this version (`docs/milestones/M7.md` section 18).

## [0.1.1] - 2026-12-29

A pre-release, with one change to how account changes are checked. Upgrade: `docs/operations.md` "Upgrade".

### Changed

- The database makes changes to authenticators, ends other sessions and deletes an account only within a minute of a password or code check by Porchlet's server. An operator removes a person's authenticator with `scripts/ops/reset-2fa.sql`, no longer through Supabase's admin API (ADR 0072). Apply the new migration before you deploy the new version.

### Fixed

- The README said that nothing user-facing worked yet; it now gives the current status.

## [0.1.0] - 2026-12-28

The first release, a pre-release: milestones M0 to M6. Each milestone's record is in [docs/milestones](docs/milestones).

### Added

- M0, repo and pipeline: Next.js and Supabase app skeleton, MIT licence, CI (lint, types, database and browser tests, secret and dependency scanning), a protected `main` branch, and architecture decision records in [docs/adr](docs/adr).
- M1, auth: sign-up with email confirmation, sign-in, sign-out and password reset, a profile per user, security headers, and rate limits on sign-in and sign-up.
- M2, workspaces and invites: workspaces, projects and members with row-level security on every table, and invitations by email.
- M3, files and approvals: files delivered through the app and stored privately, file-type and size limits, downloads, and approvals by clients.
- M4, accounts and two-factor sign-in: TOTP two-factor sign-in, resending an invitation, deleting your own account, and the settings page for two-factor.
- M5, setup wizard and operations: a one-time `/setup` wizard that configures Supabase Auth and claims the first admin, a service-unavailable page, `GET /api/health`, a script that lists stored files with no database row, and a script that lists pending migrations for upgrades.
- M6, release: `docs/settings.md` and a CI check that every environment variable the code reads is documented, `SECURITY.md`, this changelog, and `docs/setup.md`, a setup guide from an empty account to a running instance.
- M6, release files: a source archive, a CycloneDX SBOM, a record of the build inputs, third-party notices and `SHA256SUMS`, each with a build provenance attestation; `scripts/release/verify-release.sh` checks them.

- M6, hardening found during release checks: passwords of at least 12 characters and sessions of at most 12 hours (ASVS 4.0.3 L2, ADR 0062); account deletion also removes its counters, and long-expired invitations are deleted (ADR 0061); the setup wizard sets Supabase Auth's email limit to 30 an hour (#244); buttons have their own light and dark colours (#247); the stored-files script works on hosted Supabase projects (#250, ADR 0063).

- Setup wizard: Configure also sets, and Check also compares, seven more Supabase Auth values: links that live 10 minutes, email changes confirmed in both mailboxes, access tokens of one hour, refresh token rotation with its reuse interval, and anonymous sign-in and manual linking off (#263).
- Workspaces and files: the project page shows who uploaded a file and when (#264); Porchlet's own error page with a retry button, page titles that name the workspace and project, and Log out on every signed-in page (#265).
- Deleting a file, removing a member, withdrawing an invitation and leaving a workspace each ask first, also without JavaScript (#266).
- An owner can rename a workspace, and delete it with its files by typing its name; after that they can delete their account too. Every member can set a display name on the settings page (#267, ADR 0066).
- Supabase's secret key reads and writes no Porchlet table except where a migration grants it, the same on a local stack and a hosted project (#269, ADR 0067).
- Backup and restore for operators: `scripts/ops/backup.sh` and `scripts/ops/restore.sh` copy the rows and the stored files (#268, ADR 0068, [docs/operations.md](docs/operations.md)).
- The settings page lists the devices signed in to the account and can sign the others out, a session that was ended stops at once, and the settings page asks for the password before it adds an authenticator, ends sessions or deletes the account (ADR 0069).
- Security standard: every ASVS 5.0.0 Level 1 and 2 requirement is listed as met, not applicable or a deviation ([docs/asvs-level-2.md](docs/asvs-level-2.md), ADR 0071). New with it: a security log on the server's output (ADR 0070), and passwords that hold the site's or the account's name are refused, as are more common ones (#270).

### Known gaps

- No lawyer has reviewed the legal documents in `docs/legal/` or the good-faith section of `SECURITY.md`, and none is required while Porchlet is free and non-commercial (ADR 0064).
- When Supabase is unreachable (a paused project), a sign-in or other form shows a generic error instead of the service-unavailable page; `GET /api/health` answers 503 (ADR 0058).
- See `docs/milestones/M6.md` for what was checked on Vercel and Netlify and by SiegeKit, and what was not.
