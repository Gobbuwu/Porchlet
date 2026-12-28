# 0069. Sessions on the Settings page, and one password prompt for account protection

- Status: Accepted (2026-12-28, audit; spec #260). Builds on [ADR 0020](0020-session-limits-in-the-database.md), [ADR 0050](0050-totp-and-aal-rules.md) and [ADR 0052](0052-account-deletion.md).

## Context

ASVS 5.0.0 Level 2 asks that a person can see and end their sessions after proving who they are again (7.5.2), that a change to how the account is protected asks for that proof too (7.5.1), that an ended session can't be used any more (7.4.1), and that an operator can end sessions (7.4.5).

## Decision

1. `/settings` lists the account's live sessions: when each signed in, when it was last active, and which one is this browser. One plain form ends a chosen session or all others. Supabase Auth records an IP address and a browser name per session, but it sees the app's server, not the visitor, so they are not shown.
2. The database does both through `list_sessions()` and `end_other_sessions(id)`, for the caller's own sessions only. The second never ends the caller's current session; "Log out" does that.
3. On the settings page, ending sessions, adding an authenticator and deleting the account all ask for the current password through one helper, `src/lib/auth/confirm-password.ts`, under the login limits (ADR 0015, ADR 0022). Removing an authenticator keeps asking for its code (ADR 0054).
4. An ended session stops at once. An access token can't be recalled and lives up to an hour, so `private.mfa_ok()`, which every table policy and every definer function already calls, also wants the token's `session_id` to be a row in `auth.sessions`. The proxy asks Supabase Auth about the session on every protected page and sends an ended one to `/login`. This also covers "Log out", a password change and a deleted session row.
5. The operator ends sessions with SQL ([operations.md](../operations.md)).

## Options not taken

- **Supabase's own `signOut({ scope: "others" })`**: ends all others but can't list them or end one.
- **A button per session**: each would need its own password field.
- **Shorter access tokens**: narrows the hour, doesn't close it, and adds refreshes.

## Consequences

- One more call to Supabase Auth per protected page view, and one more primary-key lookup per database call.
- A database call with an ended session answers `mfa_required`. People don't see that text: the proxy sends them to `/login` first.
