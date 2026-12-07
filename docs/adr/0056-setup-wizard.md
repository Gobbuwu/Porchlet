# 0056. Setup wizard: a Supabase access token proves control, the wizard hashes the server's key, and claiming the admin locks setup

- Status: Accepted (2026-12-06, M5 spec #147, steps 2 and 3; self-reviewed under full autonomy). Replaces the hand steps of `scripts/dev/make-admin.sql` and the rate-limit key hash insert for hosted instances; amends the roadmap's M5 outline (the key is hashed, not generated). Leaves ADR 0005 unchanged: the wizard uses no secret key.

## Context

A new instance needs: Supabase Auth settings that match `supabase/config.toml` (password rules, templates, site URL, TOTP, custom SMTP), the SHA-256 of `RATE_LIMIT_KEY` in `private.rate_limit_key` (ADR 0015, 0022), and an instance admin in `private.instance` (M2 D4). Today a maintainer does these by hand. Any page that can claim an instance is a target for whoever reaches a fresh deploy first (ASVS 1.4.1, 4.1.1).

The Supabase Management API can do all of it: `PATCH /v1/projects/{ref}/config/auth` (fields listed in spec #147 D4) and `POST /v1/projects/{ref}/database/query` (body `query`, `parameters`, `read_only`; beta), authenticated by `Authorization: Bearer <token>`; "Prefer scoped PATs", which "can only reach the organizations, projects, and permissions you choose" (supabase.com/docs/reference/api/introduction, v1-update-auth-service-config, v1-run-a-query; read 2026-12-06). Limit: 120 requests a minute per user, project and endpoint.

## Options

| Option | Cost | Coverage |
|---|---|---|
| **A. Supabase token per request (chosen)** | The operator makes a scoped token; each wizard post carries it | Only someone who controls the project can act; nothing to store; the same token does the work |
| B. `SETUP_TOKEN` env var set by the operator, then the secret key for the work | Another secret to set and rotate; secret key gains new uses (ADR 0005) and can't change Auth settings | Proves control of the host, not of Supabase |
| C. First visitor claims | None | Takeover of every fresh deploy (rejected) |

## Decision

1. `/setup` is open to anyone with no session needed, but every action first reads `public.setup_locked()` (definer, boolean only, executable by `anon` and `authenticated`); true or any error answers 404 (fail closed).
2. Each action takes the token from the form, calls `GET /v1/projects/{ref}` and goes on only on 200. `{ref}` is `SUPABASE_PROJECT_REF` when set, else the first label of the host of `NEXT_PUBLIC_SUPABASE_URL` when it ends in `.supabase.co`; it must match `^[a-z0-9]{1,64}$` because it goes into a URL path (refusal `project-ref-unknown` otherwise). The token is never stored, logged, set in a cookie or echoed; failed calls log the status only. `SUPABASE_MANAGEMENT_API_URL` overrides the base only with `https:` or loopback `http:` (tests).
3. Checks before any change: every migration version bundled at build time is in `supabase_migrations.schema_migrations` (`migrations-pending`); `RATE_LIMIT_KEY` set and at least 32 characters (`rate-limit-key-missing`); `SITE_URL` an `https:` origin or loopback `http:` (`site-url-invalid`); `trustedHops()` not null (`proxy-hops-invalid`); all six SMTP fields present (`smtp-required`).
4. "Configure" sends one PATCH with spec #147 D4's values and calls `private.setup_store_key_hash(hash bytea)` with the SHA-256 computed in the app, so the key never leaves the server. Re-running gives the same state.
5. "Claim" calls `private.setup_claim_admin(email text)`: under `select ... for update` on `private.instance` it refuses `setup-locked`, `setup-incomplete` (no key hash), `account-not-found`, `account-ambiguous`, `account-not-confirmed`, then sets `admin_user_id` and `setup_completed_at` in the same transaction. Both private functions are owned by `postgres`, executable by no API role, and run only through the query endpoint. The app also refuses Claim with `setup-incomplete` when `GET /v1/projects/{ref}/config/auth` doesn't show D4's values.
6. The admin signs up through `/signup` after Configure, so the configured mailer is proved by their own confirmation email.
7. Wizard posts take one hit of rule `setup` (10 per 10 minutes per visitor IP) before calling Supabase. On a fresh instance no key hash is stored yet, so the limiter answers unavailable; then, and only while `setup_locked()` is false, the wizard goes on without the limit and logs `setup limit unavailable` (amended 2026-12-06, found writing #150's tests). Accepted because a Supabase token can't be guessed (`sbp_` plus 40 hex characters, 160 bits) and Supabase limits the Management API to 120 requests a minute per endpoint; the limit protects the server's own budget once the instance is configured.
8. Unlocking is an operator SQL step (`docs/operations.md`), never an app path.

## Consequences

- `public.setup_locked()` tells anyone whether an instance is set up. Accepted: the home page shows the same by whether sign-in works.
- A legacy (account-wide) token works too; the wizard's help text recommends a scoped one and lists the permissions (exact set unverified, V2).
- Self-hosted Supabase (no Management API) keeps the SQL scripts; out of scope for 0.1.0.
- If the query endpoint ignores `parameters` (V1), the wizard must not fall back to string building: the ticket stops and the decision is revisited.
