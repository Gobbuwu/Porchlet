# Changelog

All notable changes to Porchlet are recorded here. The format follows [Keep a Changelog 1.1.0](https://keepachangelog.com/en/1.1.0/), and the project uses [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

Milestones M0 to M6 make up the first release, 0.1.0. Each milestone's record is in [docs/milestones](docs/milestones).

### Added

- M0, repo and pipeline: Next.js and Supabase app skeleton, MIT licence, CI (lint, types, database and browser tests, secret and dependency scanning), a protected `main` branch, and architecture decision records in [docs/adr](docs/adr).
- M1, auth: sign-up with email confirmation, sign-in, sign-out and password reset, a profile per user, security headers, and rate limits on sign-in and sign-up.
- M2, workspaces and invites: workspaces, projects and members with row-level security on every table, and invitations by email.
- M3, files and approvals: files delivered through the app and stored privately, file-type and size limits, downloads, and approvals by clients.
- M4, accounts and two-factor sign-in: TOTP two-factor sign-in, resending an invitation, deleting your own account, and the settings page for two-factor.
- M5, setup wizard and operations: a one-time `/setup` wizard that configures Supabase Auth and claims the first admin, a service-unavailable page, `GET /api/health`, a script that lists stored files with no database row, and a script that lists pending migrations for upgrades.
- M6, release: `docs/settings.md` and a CI check that every environment variable the code reads is documented, `SECURITY.md`, this changelog, and `docs/setup.md`, a setup guide from an empty account to a running instance.

### Known gaps

- The legal documents in `docs/legal/` (privacy policy template, data inventory) have not yet been reviewed by a lawyer.
