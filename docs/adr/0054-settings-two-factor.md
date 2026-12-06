# 0054. The settings page: a set-up in progress waits in a cookie, and owners are told to turn two-factor on

- Status: Accepted (2026-12-06, M4 ticket #112; self-reviewed under full autonomy). Refines ADR 0050 decisions 3 and 6, and ADR 0018 for a page whose answer carries a secret.

## Context

1. Supabase Auth returns a new factor's QR image and secret once, from `mfa.enroll`. A native form post (no JavaScript) can only be answered by a redirect (ADR 0018), and a URL is no place for a secret.
2. The QR image Supabase returns is an SVG with one `<rect>` per module: about 320 kB for the 65 x 65 grid (measured on the local stack), against a 4 kB limit per cookie.
3. Supabase Auth refuses `mfa.unenroll` of a verified factor below AAL2 (422 `insufficient_aal`, measured), allows it for an unverified one, and refuses a second factor with the name of an unverified one (422 `mfa_factor_name_conflict`).
4. Owner writes that go through RLS are refused by the `aal2()` policies as 42501 or as no rows (ADR 0050 decision 3), which are also what a client gets for a write that is not theirs.

## Decision

1. `/settings` is a page of plain forms on Server Actions (like `/mfa`); every answer is a redirect to the page with a message code. The factor being set up waits in an HttpOnly, SameSite=Strict cookie (`__Host-` over HTTPS) for ten minutes: the factor id, the secret, and the QR as its module grid, 1 bit per module (about 700 characters). The page draws a small SVG from the grid. If Supabase's SVG is not in the expected shape, the factor is removed and the user gets the general error, rather than a secret with no code.
2. The cookie is shown only while its factor is still one of the signed-in user's unverified factors, so a cookie left by someone else, or for a factor already confirmed, shows nothing. Logging out clears the cookie. Starting a new set-up removes the user's other unverified factors; "Cancel" does too.
3. "Turn on" and "Remove" check a code through one function (`src/lib/auth/mfa-code.ts`, moved out of `/mfa`'s action), so the limit of 100 wrong codes a day and the one-use guard of ADR 0053 hold for all three forms. "Remove" always asks a right code of that factor, whatever the session's level, then unenrolls and calls `refreshSession()` (ADR 0050 decision 6).
4. A workspace action marked `owner` that RLS refuses (42501, or no rows) to a session below AAL2 answers `mfa-required` when the user is an owner of the workspace, or has a verified factor to prove first (Supabase's `nextLevel` is `aal2`; a user with a factor sees no rows at AAL1, so the membership read cannot tell them from a stranger). A client or a stranger still gets `not-allowed`. The factor case is a guess (UX only): a client with a factor whose session is at AAL1 (a stale tab) is also sent to Settings, and after the code gets `not-allowed`. Definer functions raise `mfa_required` themselves. The message's word "Settings" is a link.
5. A password change by a password session of a user with a verified factor is refused by Supabase Auth (401 `insufficient_aal`, measured). `setNewPassword` used to treat every 401 as an ended session and log the user out; it now keeps the session and answers `password-needs-code`, whose first words link to `/mfa?next=/reset`.

## Consequences

- The secret sits in a cookie for up to ten minutes, for a factor that does nothing until verified; the cookie is HttpOnly and never sent cross-site.
- Supabase changing its QR SVG format makes set-up fail closed (general error, a warning in the log) until `readQrGrid` is updated.
- An owner at AAL1 who posts an owner action costs one more read (and possibly one Auth call) after the refusal; nothing on the success path.
