# 0050. TOTP second factor, and AAL rules in the database

- Status: Accepted (2026-12-05, M4 plan, spec #104 D1 to D7; self-reviewed under full autonomy). Closes M2 D1 (option A) and M3 D13.

## Context

Owner actions have accepted password-only (AAL1) sessions since M2 (M2.md D1, T17; M3.md T16). Supabase Auth issues an `aal` claim (`aal1`, `aal2`) and offers TOTP enrolment, challenge, verify and unenroll on every plan ([auth-mfa](https://supabase.com/docs/guides/auth/auth-mfa)). Its docs give three enforcement patterns; the database must enforce, because Server Actions and the REST API can be called without the app's pages (ADR 0004). Supabase limits challenge and verify to 15 a minute per IP (bursts 30) ([rate limits](https://supabase.com/docs/guides/auth/rate-limits)); every call comes from this server, so that limit is shared by all users. Supabase has no recovery codes ([platform MFA](https://supabase.com/docs/guides/platform/multi-factor-authentication)).

## Options

| Option | Cost | Effect |
|---|---|---|
| **A. Opted-in `mfa_ok()` on every table and definer function, plus `aal2()` on owner checks (chosen)** | One restrictive policy per table, one check per definer function, AAL claims in owner tests | A user who enrolled is protected everywhere; owners must enrol; clients choose |
| B. AAL2 for everyone | Every client must enrol before seeing anything | Blocks the portal's main user for little gain: clients' writes are their own uploads and decisions |
| C. Check AAL in the app only | Least SQL | Fails ADR 0004: the REST API and direct action posts skip the app's checks |

## Decision

1. `private.aal2()`: `(auth.jwt() ->> 'aal') = 'aal2'`. `private.mfa_ok()`: `aal2()` or no row in `auth.mfa_factors` for `auth.uid()` with `status = 'verified'`. Both `stable`, definer, `search_path = ''`, executable by `authenticated`.
2. Every table in `public` gets `create policy <table>_mfa_ok on public.<table> as restrictive for all to authenticated using (private.mfa_ok()) with check (private.mfa_ok())`. Every `public` security-definer function that `authenticated` can execute starts with `if not private.mfa_ok() then raise exception 'mfa_required'; end if;` (P0001). A pgTAP catalog test fails on a table or function without it (as ADR 0038 does for grants). `rate_limit_take` and `rate_limit_release` are key-gated and called by `anon` (ADR 0022): exempt, listed by name in the test.
3. Owner checks require `aal2()`: the owner policies on `workspaces`, `workspace_members` (owner branch), `invitations`, `projects`, and the owner branches of `create_workspace`, `create_invitation`, `resend_invitation` (ADR 0051), `add_file`, `start_delete` and `finish_delete`. A definer function raises `mfa_required`; an RLS refusal stays 42501. The app maps `mfa_required` to a message with a link to `/settings`, and a workspace action marked owner-only checks the JWT's `aal` before calling, so an RLS refusal also shows that message (UX only).
4. The proxy sends a session with `aal1` whose user has a verified factor (`mfa.getAuthenticatorAssuranceLevel()`: `nextLevel = aal2`) from protected pages to `/mfa?next=<path>`. `/mfa` is a plain form (ADR 0018): one code field and the factor picker when there are several.
5. Wrong codes: rule `mfa-fail:<sha256(user id), 32 hex>`, 100 per 86,400 s, through `rate_limit_take` before each verify, released on success (ADR 0015, 0022). SiegeKit R4 `code-limit` reports a page that allows more than 100 wrong codes a day (docs/siegekit-schedule.md R4); ASVS 2.2.1 allows at most 100 an hour.
6. Unenroll only at AAL2 (Supabase refuses otherwise, unverified U4); then `refreshSession()` so the claim drops to `aal1` at once (Supabase docs note).
7. Lost devices: `scripts/ops/reset-2fa.sql` (operator, `psql` as `postgres`) deletes one user's factors after an out-of-band identity check (ASVS 2.5.7). A reset link gives an AAL1 session only, so it never bypasses the factor.

## Consequences

- Existing owner tests need AAL2 claims and enrolled owners before the code lands (test-only PR, T6).
- Every new table and definer function must carry the check; the catalog test enforces it.
- The 15-a-minute Supabase limit is project-wide for this server; fine for a small instance, recorded in M4.md.
- A thief with the password can burn the victim's 100 daily codes (a one-day lockout of the second step only). Accepted: it needs the password, and the operator can see it in `private.rate_limit` rows.
