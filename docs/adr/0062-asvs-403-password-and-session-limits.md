# 0062. ASVS 4.0.3 L2 alignment: 12-character passwords, 12-hour absolute sessions, idle limit kept at 2 hours

- Status: Accepted (2026-12-09, M6 spec #195 US19, D21; ticket #214). Changes the 10-character minimum of [ADR 0021](0021-password-length-and-login-check.md) and the 24-hour absolute lifetime of [ADR 0020](0020-session-limits-in-the-database.md). DoD: the ASVS 4.0.3 L2 items 2.1.1 and 3.3.2 in `docs/security-mapping.md`.

## Context

Porchlet targets ASVS L2, and the 1.0 bar names version 4.0.3. Two L2 items differ from what M1 built (text read from the OWASP/ASVS v4.0.3 tag, 2026-12-09):

- **2.1.1**: "Verify that user set passwords are at least 12 characters in length (after multiple spaces are combined)." M1 set 10.
- **3.3.2**: re-authentication "periodically both when actively used or after an idle period": L1 30 days; **L2 12 hours or 30 minutes of inactivity, 2FA optional**; L3 12 hours or 15 minutes of inactivity with 2FA. M1 set 24 hours absolute and 2 hours idle.

## Decision

1. **Password minimum: 12 characters** (code points, as in ADR 0021) in all four places that hold it: `MIN_LENGTH` in `src/lib/auth/password-check.ts` (and its message, the `/reset` label and the field's `minLength`), `minimum_password_length` in `supabase/config.toml`, `password_min_length` in the setup wizard's fixed Auth settings (ADR 0056 D4, `src/lib/setup/auth-config.ts`), and `docs/settings.md`. Spec `e2e/password-length-12.spec.ts` pins the app, the local config (through the Auth API) and the wizard's value.
2. **Absolute session lifetime: 12 hours.** Migration `20261209000000_session_lifetime_12h.sql` sets the one `private.session_limits` row to 12 hours and shortens `not_after` of sessions that exist when it runs. Both statements are data changes under ADR 0047 and carry its marker. The table's check constraint is unchanged. An access token issued before the limit still lives up to `jwt_expiry` (1 hour), so the effective absolute limit is at most 13 hours (ADR 0020).
3. **Idle limit stays 2 hours: a recorded deviation.** L2 asks for 30 minutes of inactivity as the alternative to 12 hours. Porchlet does not meet that alternative. It enforces the 12-hour alternative and keeps the 2-hour idle limit on top of it, so it is stricter than the 12 hours alone and looser than 30 minutes.

## Why the idle limit cannot go to 30 minutes

- Supabase Auth sees activity only when a session refreshes, and the access token lasts `jwt_expiry` = 3600 s (`supabase/config.toml`, read 2026-12-09). The `idle_timeout` check constraint (`> interval '1 hour'`, migration `20261124010000_session_limits.sql`) exists for that reason (ADR 0020), so the effective idle limit is between 1 and 2 hours.
- A 30-minute idle limit would need either a `jwt_expiry` of 30 minutes or less (more refreshes, and more rate-limit pressure on `rate_limit_token_refresh`; also a hosted-project setting the wizard would have to write and read back), or idle tracking in the app (ADR 0020 option 2: a signed cookie or a database write per request, and not binding on a client that talks to Supabase directly). Neither was built or measured for this ticket: **unverified** what either costs.
- The 12-hour alternative is met without them, and 2FA (TOTP, M4) is optional at L2.

## Consequences

- Users sign in again after at most 12 hours (up to 13 with a live access token), and after 1 to 2 hours away.
- Existing accounts with a 10- or 11-character password are not locked out: `loginNeedsPasswordChange` (ADR 0021) flags anything shorter than the minimum at the next login and forces a change before the app can be used. Unverified on a hosted project.
- A hosted project configured before this change keeps `password_min_length` 10 until the wizard's Configure runs again; the app's own check refuses 10 and 11 characters anyway (ADR 0021).
- 2.1.1's "after multiple spaces are combined" is not implemented: a password is counted as typed. Not covered by this ticket; **gap**, not recorded elsewhere.
- `src/lib/auth/common-passwords.ts` still holds 10- and 11-character entries. They can no longer match (the length check comes first) and are harmless; the generator is unchanged.
- Closing the idle gap later means measuring the two options above through the real Auth server (`scripts/ci/session-limit-check.sh`) and a new ADR.
