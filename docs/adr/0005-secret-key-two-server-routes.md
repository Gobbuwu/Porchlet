# 0005. Secret key used in two server routes only

- Status: Accepted (2026-11-23, from the design doc). Updated 2026-11-25 by [ADR 0024](0024-invite-delivery.md): the invite email is sent from a Server Action, not `/api/invite`, and the CI check below exists. Amended 2026-12-02 by [ADR 0036](0036-server-only-storage.md): three more uses, storing, fetching and removing file bytes (M3 storage slices).

## Context

The Supabase secret key bypasses RLS. If it leaks into browser code, or is used to read user data, ADR 0004's model fails.

## Decision

`SUPABASE_SECRET_KEY` is used only in `/api/setup/*` (bucket and admin account setup, M5) and for sending the invite email. It is never prefixed `NEXT_PUBLIC_` and never used to read user data.

As built in M2 (ADR 0024): the invite email is sent by `sendInviteEmail` in `src/lib/supabase/admin.ts`, the only module that reads the key, called only by the `inviteClient` Server Action in `src/app/w/actions.ts` after `create_invitation` succeeded as the signed-in owner. The module starts with `import "server-only"`. M5 adds the setup routes to the allowed list.

Amended by ADR 0036 (M3): the key also stores, fetches and removes file bytes in the private `deliverables` bucket, from `admin.ts` only, called only by the upload Server Action, the download route and the delete action. Each call uses only the path of a `files` row that the signed-in member's own session returned in the same request (from `add_file`, or a row read under RLS), never a path, bucket or id taken from the request. Fetching bytes is reading user data, so the rule above changes to: the key never reads user data that the member's own session hasn't first been shown to be allowed to read. No other storage call (list, copy, move, signed links) uses the key. `check-secret-key-use.sh` allows exactly those callers when they land (#60 upload and download, #62 delete).

## Consequences

- CI fails the build if `sb_secret_` appears in `.next/static` (CI PR in M0).
- Code review rejects any new use of the secret key outside those places; `scripts/ci/check-secret-key-use.sh` (CI, since M2) fails on the key's name, `sb_secret_`, `service_role` or `.auth.admin` in `src/` outside `admin.ts`, on an import of `admin.ts` from anywhere but the invite action, and on `admin.ts` without `server-only`.
- `.env.example` documents the variable without a value.
