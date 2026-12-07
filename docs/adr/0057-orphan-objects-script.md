# 0057. Objects with no row: an operator script, dry run by default

- Status: Accepted (2026-12-06, M5 spec #147 D9; self-reviewed under full autonomy). Follows ADR 0036 invariant I4. Leaves ADR 0005's list of the app's secret-key uses unchanged.

## Context

ADR 0036 I4: an object whose `files` row is gone can arise only if a store lands more than 15 minutes after its `add_file`. Such bytes are unreadable and outside every quota, but they cost storage. Deleting rows from `storage.objects` by SQL doesn't remove the bytes and is blocked on hosted (unverified V3); the Storage API with the secret key removes them.

## Options

| Option | Cost | Coverage |
|---|---|---|
| **A. Operator script (chosen)** | Run by hand | No new app path; the operator's own shell holds the key |
| B. Cron in the app (route + secret key) | A new secret-key use and a public trigger route to protect | Automatic |
| C. Nothing | Bytes pile up, unbounded only by the store timeout | None |

## Decision

`scripts/ops/orphan-objects.mjs`: reads `SUPABASE_URL` and `SUPABASE_SECRET_KEY` from the shell, lists objects in `deliverables` created more than 24 hours ago whose name matches no `files.object_path`, prints them, and removes them only with `--delete`. It never touches a path that a row names. Documented in `docs/operations.md`; self-test on the local stack in CI.

## Consequences

Orphans stay until the operator runs the script. A row inserted after the listing can't be hit, because only objects older than 24 hours are candidates and a row's object path is a fresh uuid.
