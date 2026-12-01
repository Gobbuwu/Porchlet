# 0044. Writing functions lock what they check: a lock lint and a race matrix in CI

- Status: Accepted (2026-12-01). Issue #54 (spec #48, gate ticket M3 6, bug class 2 in project file `porchlet-m3-replan/bug-classes.md`), after the GO from the #53 prototype (PR #75, M3.md section 10).

## Context

Bug class 2: a `security definer` function that writes reads a row without a lock, so a change committed while it runs isn't seen and the write lands on a state its checks no longer allow. Four `/review-critical` rounds on PR #42 found slot-lifecycle bugs of this kind one at a time. The #53 prototype showed a text lint finds a missing lock clause (14 of 14 planted removals) but not lock order or which lock covers which read; that needs two sessions.

## Decision

1. **The rule.** A writing function locks every row its checks rely on, to the end of the transaction. A change to that row then waits for the call to commit, and a call that waits on a change re-reads the row and refuses. `private.member_role_locked(workspace)` is the one place a writing function reads the caller's membership (`for share`); `private.is_owner` stays for read-only callers.
2. **Lock lint** (`scripts/ci/lock-lint/lint.py`, Lint job). As built in #53 (standard-library tokenizer, all migrations at once, final state of each function). In a writing `security definer` function and everything it calls, every table read needs a lock clause or a `-- nolock: <reason>` comment on its line. The findings in migrations already on `main` (which can't be edited) are in `scripts/ci/lock-lint/baseline.txt`, one line each with its reviewed reason. An entry the lint no longer finds, or one with no reason, fails the gate, so the baseline only shrinks. Self-test (`test.py`) in the same job: PR #42's planted removals, 34 edge cases, and on the real migrations a planted missing lock, a stale entry and a reason-less entry.
3. **Race matrix** (`scripts/ci/db-race-check.sh` section 7, Database job). Rows: every function that `anon` or `authenticated` can execute and that can write (volatile, in `public` or `private`), read from the catalog, so a new function fails the check until it has a row. Columns: member removal, archive, row delete. Each cell is a case (session 1 makes the change and holds it 2 s; session 2's call must wait on a lock, then refuse with the cell's key) or `n/a: <why>`. A row with an empty cell fails.

Baseline, not a migration that redefines each function with `nolock` comments: the 7 entries are reviewed reads, and redefining 6 functions for comments only would change hosted databases for no behaviour change.

## Evidence

Local stack (Linux amd64, Docker, PostgreSQL 17.12, Supabase CLI from `package-lock.json`). Raw outputs in project files `porchlet-m3/t54-lock-gate/`.

| Check | Result |
|---|---|
| Lint on `main`'s migrations | 14 findings in 9 functions (as #53 measured). After this change: 7, all in the baseline; `create_invitation`'s 4 remaining unlocked reads carry `nolock` reasons; `is_owner` is no longer called by a writing function |
| Lint self-test before the code (tests committed first) | 4 new tests failed (no `--baseline`), 8 old passed; after: 12 of 12 |
| Race matrix before the fix | 3 of 4 cases failed, each "did-not-wait": `create_invitation` x member removal, `clear_unconfirmed_signup` x member removal and x row delete. Each call went through after the change committed |
| Race matrix with the fix | 4 of 4 pass, plus the 6 earlier checks |
| `accept_invitation`'s `for update` removed in the local database | its row-delete case fails: the call waited only at its `UPDATE`, then joined the workspace through a withdrawn invitation; restored, it passes |
| pgTAP, plpgsql_check lint | 430 of 430; no schema errors |

Removing an owner needs a second owner, which the app never makes, and an owner withdrawing their own invitation during their own `clear_unconfirmed_signup` call is one person's two actions, so no app path reached the three gaps: hardening, not a security advisory.

## Consequences

- M3's `add_file` and `set_approval` get their rows when they land; the archive column (`projects.status`) is n/a for every function today.
- The lint still can't see lock order, deadlocks or which lock covers an aggregate; the race matrix and the hand-written race checks cover those.
- Hosted databases need the new migration `20261201230000_lock_checked_rows.sql`.
