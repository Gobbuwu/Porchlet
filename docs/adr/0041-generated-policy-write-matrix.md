# 0041. A generated write matrix tests every UPDATE and DELETE in `public` as outsiders

- Status: Accepted (2026-12-01). Issue #51 (spec #48, gate ticket M3 3, bug class 1 in project file `porchlet-m3-replan/bug-classes.md`). Built as `supabase/tests/database/005_policy_matrix.test.sql`.

## Context

Bug class 1: a write policy that leans on another policy, or on how the test calls it. The `files` delete policy of the closed PR #42 checked membership only through the select policy, and Postgres skips the select policy for a `DELETE` with no `WHERE` and no `RETURNING` (M3 review RC-90a #1). In M2, owner write policies accepted any owner of any workspace, and the tests passed because they filtered by id or used `RETURNING` (M2 review, planted P38 to P42). Each policy was tested by hand, one call form per test, so a new table or policy was only as well tested as its author remembered.

## Decision

One pgTAP test, built from the catalog at run time, so a table, view or policy that a later migration adds is tested with no edit to the test:

1. **What runs.** For every table, partitioned table and view in `public`, for `UPDATE` and for `DELETE`, one unfiltered statement: `delete from t`, or `update t set c1 = k1, ...` with no `WHERE` and no `RETURNING`. The `SET` list is every column the role may update (or the first settable column, so a missing grant is refused by Postgres itself), each set to a **constant**: that column's value in one row of the relation, all from the same row, read as `postgres` first. Not `set c = c`: reading a column makes Postgres apply the select policy as well, which hid a planted any-owner update policy (measured, below).
2. **Who runs it.** Six outsiders of the victim workspace X: `anon`; a user in no workspace; the owner and a client of another workspace; the instance admin; a user invited to X who hasn't accepted. Every signed-in actor has `aal2` in the JWT, because an attacker can turn on 2FA for their own account.
3. **How it is counted.** As `postgres`, from a snapshot of the `ctid` of every row the test has inserted (rows whose `xmin` is the test's transaction) in every `public` table, taken after X's rows exist and before the outsiders and their own rows do. Rows already in the database, such as a local stack's E2E leftovers, are not X's and don't count. After each write, a victim row whose `ctid` is gone was deleted or rewritten (an `UPDATE` writes a new row version even when no value changes). Counting every table after every write also catches cascades, triggers and updatable views. Each write runs in a subtransaction that is always rolled back; an error while counting stops the test instead of reading as "0 changed".
4. **What must hold.** (1) Every `public` table has victim rows, so a new table fails the test until X has rows in it (fail closed). (2) Every relation, command and actor ran. (3) No outsider changed a victim row: the gate. (4) For every `UPDATE` or `DELETE` that `authenticated` is granted, X's owner or client changes a victim row with the same statement, so the statements reach rows and a 0 in (3) means refused. (5) Every `UPDATE`, `DELETE` or `ALL` policy in `public` sits on a table whose grant lets `anon` or `authenticated` reach it, so the matrix runs it. (6) A write that failed failed with 42501, not with another error that would also leave 0 rows.

## Evidence

Local stack (Linux amd64, Docker 29.9.3, PostgreSQL 17.12, Supabase CLI 3.2.0), each plant applied to the database outside the test, the test run, the plant removed. For P8b and P8c, X's row for the new table is added to a copy of the test just before the snapshot, as the migration adding a table would; nothing else in the test changes (project files `porchlet-m3-gates/51/`: `plants.sh`, `planted-run1-set-c-equals-c.txt`, `planted-run3.txt`):

| Plant | Fails |
|---|---|
| P1 any-owner `UPDATE` policy on `projects` | 3 (other workspace's owner) |
| P2 `DELETE` policy on `invitations` with no membership check | 3 (all five signed-in outsiders) |
| P3 `DELETE` policy `using (true)` on `workspace_members` (leans on the select policy) | 3 |
| P4 any-member `UPDATE` policy on `workspaces` | 3 (other workspace's owner and client) |
| P5 `UPDATE` policy on `invitations`, which grants no update | 5 |
| P6 `DELETE` granted on `workspaces` with no policy | 4 |
| P7 updatable view over `projects` with grants (the view's owner bypasses RLS) | 3 |
| P8a new table with correct policies and no rows in X | 1 and 4 |
| P8b new table with a row in X and a delete policy for any signed-in user | 3 |
| P8c new table with a row in X and an owner-only delete policy (control) | none |
| P8d new table whose only row was already in the database (not X's), delete policy `using (true)` | 1 and 4 |
| P9 RLS turned off on `projects` | 3 |
| P10 a trigger that raises on every `projects` update | 4 and 6 |
| Unchanged database | none |

With `set c = c` (the first test commit), P1 and P4 passed: the read applied the select policy, which hides X's rows from outsiders. Hence the constant.

## Consequences

- A migration that adds a table must add rows of workspace X for it in `005_policy_matrix.test.sql`, or test 1 fails. The table, its policies and both commands are then tested with no other edit.
- A grant nobody can use (P6) and a policy no grant reaches (P5) fail. A policy for a role other than `anon` or `authenticated` would fail test 5 too; none exists.
- A trigger or constraint that refuses an outsider with an error other than 42501 fails test 6. The project already uses 42501 for "not allowed".

## Not covered

- **Inside workspace X**: a client doing what only the owner may (for example a client-writable owner-only column). The matrix doesn't know each role's intended rights; the per-table tests (040, 050) cover them.
- **`INSERT`**: an outsider inserting into X. Bug class 1 is about `UPDATE` and `DELETE`; inserts are checked per table.
- **Other schemas**: `storage.objects` (spec #48 gives logged-in users no storage policies; the storage tickets test that), `private` (no grants for the API roles, `000_baseline` test 6).
- **Writes through functions** (RPCs and definer functions): they run as their owner and are tested per function.
- **Unique columns in the `SET` list**: an `UPDATE` that reaches two or more rows would fail with 23505 and fail test 6, loudly but without naming the cause. No updatable column is unique on `main`.
