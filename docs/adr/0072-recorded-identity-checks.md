# 0072. The database holds account changes to a password check the server recorded

- Status: Accepted (2026-12-29, full audit). Extends [ADR 0069](0069-account-sessions.md).

## Context

ADR 0069 asks for the current password on the settings page before a change to how the account is protected. The change itself is made somewhere else: by Supabase Auth (authenticators) or a database function (sessions, account deletion). Those should keep the rule too, so that it doesn't rest on one page.

Neither can check a password by itself: Supabase Auth's re-authentication by email covers password changes only, and Postgres never sees the password. Porchlet's server can, and it already shares a secret with the database, `RATE_LIMIT_KEY` ([ADR 0015](0015-own-auth-rate-limiter.md)).

## Decision

1. After the server has checked the password, or the authenticator's code when removing one, it calls `public.record_identity_check` with `RATE_LIMIT_KEY`. The database keeps one row per account in `private.identity_checks`, with the session and the time.
2. The change uses that row up. It works once, within a minute, for that account; ending sessions and deleting the account also want the same session.
3. `delete_account`, `end_other_sessions` and a trigger on `auth.mfa_factors` (adding an authenticator, removing a confirmed one) refuse without it: `identity_check_required`, shown as "Enter your current password".
4. The trigger acts only on Supabase Auth's own database role. An operator's SQL, a restore and the deletion of an account are not held to it.

## Options not taken

- **A Supabase Auth hook**: the hooks cover sign-in attempts, tokens and emails, not adding or removing an authenticator.
- **A fresh sign-in time in the access token**: a session refreshed for hours keeps its first sign-in time, so people would have to sign in again instead of typing their password.
- **The server makes the change with the secret key**: it would give the settings page a key that can change any account (ADR 0005 keeps that to one file).

## Consequences

- An operator can't remove a confirmed authenticator through Supabase's admin API; `scripts/ops/reset-2fa.sql` still does it ([operations.md](../operations.md)).
- A wrong `RATE_LIMIT_KEY` also stops these changes, as it already stops sign-in.
- The trigger sits on a table that Supabase owns. A Supabase Auth change could affect it, and `e2e/identity-checks.spec.ts` would show that on the next update of the local stack.
- Supabase Auth's own sign-out calls keep Supabase's rules, so ASVS 7.5.2 stays a deviation (ADR 0071). An email address changes only after a click in both mailboxes; Porchlet has no page for it.
