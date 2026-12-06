# 0053. The two-factor page: a day-long limiter window and a one-use guard for codes

- Status: Accepted (2026-12-06, M4 ticket #111; self-reviewed under full autonomy). Refines ADR 0050 decision 5 and ADR 0022.

## Context

ADR 0050 decision 5 limits wrong codes to 100 a day per account through `rate_limit_take`. Measured on the local stack while building `/mfa`:

1. `rate_limit_take` returned null (the app answers "Something went wrong") for any window over 3,600 s, and deleted hits older than 1 hour. A rule of 86,400 s was refused outright.
2. Its buckets are per visitor address. The rule must be per account whatever the address (the locked spec logs in from a second address and expects the same refusal).
3. Supabase Auth accepted the same TOTP code in a second session (U6: the second login of the same user with the code just used reached `/w` at AAL2). ASVS 4.0.3 2.8.4 wants a code used once.
4. A redirect from a Server Action renders its target without the proxy (ADR 0018, measured in M1), so neither the login action nor the code action may leave the next step to the proxy.

## Decision

1. Migration `20261206100000_rate_limit_day_window.sql` replaces `rate_limit_take` with windows of 1 to 86,400 s and a retention of 1 day for hits. Nothing else changes (same signature, grants and locking).
2. The two-factor rules pass a constant address that does not parse (`MFA_BUCKET_IP`), which the function files under `unknown`: one bucket per scope, so per account.
3. `mfa-fail:<sha256(user id), 32 hex>`: 100 per 86,400 s, taken before each check and given back on a right code.
4. `mfa-used:<sha256(factor id:code), 32 hex>`: 1 per 90 s (a code is good for the step before, the current and the next). The attempt claims its code before Supabase checks it, so two posts of one code cannot both pass; the claim goes back when Supabase refuses the code. A claimed code answers `mfa-code-wrong`, and its failure slot stays counted.
5. The login action sends a user with a verified factor straight to `/mfa?next=`, and the code action sends a session flagged for a password change to `/reset` (U2), for the reason in context 4.
6. The proxy asks Supabase Auth for the assurance level with the access token (`getAuthenticatorAssuranceLevel(jwt)`, one call to `/user` per protected page view at AAL1) rather than reading the user from the cookie, which the visitor can edit.

## Consequences

- Every protected page view at AAL1 costs one more Auth call; AAL2 sessions and signed-out visitors cost none.
- `private.rate_limit_hits` keeps a day of rows instead of an hour of them.
- The 100 wrong codes a day can be burned by someone with the password (ADR 0050, accepted).
