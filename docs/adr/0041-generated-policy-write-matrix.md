# 0041. A generated write matrix tests every UPDATE and DELETE in `public` as outsiders

- Status: Accepted (2026-12-01). Issue #51 (spec #48, gate ticket M3 3, bug class 1 in project file `porchlet-m3-replan/bug-classes.md`). Built as `supabase/tests/database/005_policy_matrix.test.sql`.

## Context

Bug class 1: a write policy that leans on another policy, or on how the test calls it. The `files` delete policy of the closed PR #42 checked membership only through the select policy, and Postgres skips the select policy for a `DELETE` with no `WHERE` and no `RETURNING` (M3 review RC-90a #1). In M2, owner write policies accepted any owner of any workspace, and the tests passed because they filtered by id or used `RETURNING` (M2 review, planted P38 to P42). Each policy was tested by hand, one call form per test, so a new table or policy was only as well tested as its author remembered.

## Options

How an unfiltered `UPDATE` sets its columns, the one real choice (both measured through the test on the local stack, plants below):

| Option | Planted any-owner `UPDATE` policy (P1) | Planted any-member `UPDATE` policy (P4) |
|---|---|---|
| `set c = c` | missed | missed |
| `set c = <constant>` (chosen) | caught | caught |

`set c = c` reads the row, and when an `UPDATE` reads a column Postgres applies the select policy too, which hides X's rows from outsiders. So it tested a filtered write after all. A constant reads nothing.

## Decision

One pgTAP test, built from the catalog at run time, so a table, view or policy that a later migration adds is tested with no edit to the test other than adding X's rows for a new table:

1. **What runs.** For every table and partitioned table in `public`, and every view Postgres can write (`pg_relation_is_updatable`, including `INSTEAD OF` triggers), for `UPDATE` and for `DELETE`: one unfiltered statement, `delete from t` or `update t set c1 = k1, ...`, with no `WHERE` and no `RETURNING`. The `SET` list is every column the role may update (or the first writable column, so a missing grant is refused by Postgres itself), each set to a constant. Each `UPDATE` runs twice, with constants from two rows:
   - X's first row of that table (by `ctid`; for a view, its first row as text), read as `postgres`, so every run writes the same values and a row moved into X shows up;
   - the first row the actor can see that isn't X's, read as the actor (skipped when there is none): the values the actor's own rows hold. With X's values only, a correct `WITH CHECK` refuses the write with 42501 and hides a `USING` clause that reaches X's rows, so another workspace's owner could move X's project into their own workspace unseen (planted P15, measured).

   A view Postgres can't write, and an `UPDATE` of a relation with no writable column, are skipped: Postgres refuses them before any grant or policy.
2. **Who runs it.** Six outsiders of the victim workspace X: `anon`; a user in no workspace; the owner and a client of another workspace; the instance admin; a user invited to X who hasn't accepted. Every signed-in actor has `aal2` in the JWT, because an attacker can turn on 2FA for their own account.
3. **How it is counted.** As `postgres`, after each write, in the schemas `public`, `private`, `auth` and `storage`:
   - the victim rows that are gone or rewritten. The victim rows are the rows the X fixture added (all rows after it minus all rows before it, by `ctid`, so rows a trigger writes in a subtransaction count, and a local stack's leftover rows don't). An `UPDATE` writes a new row version even when no value changes;
   - new row versions (not there before the write, in any table of those schemas, empty ones included) whose text holds one of X's ids (every uuid in the text of X's rows in `public`, so arrays and json count): an outsider's own row moved into X, or a trigger writing into X.

   Each write runs in a subtransaction that is always rolled back; an error while counting stops the test instead of reading as "0 changed".
4. **What must hold.** (1) Every `public` table has rows of X, so a new table fails until X has rows in it (fail closed). (2) Cross-checked against `information_schema`: every table and every view it calls updatable ran both commands as every actor (`UPDATE` where a column is writable). (3) No outsider changed a row of X or wrote a row with X's id: the gate. (4) For every `UPDATE` or `DELETE` that `authenticated` is granted, X's owner or client changes a victim row with the same statement, so the statements reach rows and a 0 in (3) means refused. `anon` holds no table privilege in `public` (`000_baseline` test 2), so it needs no control. (5) Every `UPDATE`, `DELETE` or `ALL` policy in `public` sits on a table whose grant lets `anon` or `authenticated` reach it (for `ALL`, either command), so the matrix runs it. (6) A write that failed failed with 42501, not with another error that would also leave 0 rows.

## Evidence

Local stack (Linux amd64, Docker 29.9.3, PostgreSQL 17.12, Supabase CLI 3.2.0). Each plant is applied to the database outside the test, the test runs, the plant is removed. For P8b and P8c, X's row for the new table is added to a copy of the test just before the victim rows are taken, as the migration adding a table would; nothing else in the test changes. Project files `porchlet-m3-gates/51/`: `plants.sh`; `planted-run1-set-c-equals-c.txt` (first version), `planted-run6.txt` (final); `p15-before-fix.txt`.

| Plant | Fails |
|---|---|
| P1 any-owner `UPDATE` policy on `projects` | 3 (other workspace's owner) |
| P2 `DELETE` policy on `invitations` with no membership check | 3 (all five signed-in outsiders) |
| P3 `DELETE` policy `using (true)` on `workspace_members` (leans on the select policy) | 3 |
| P4 any-member `UPDATE` policy on `workspaces` | 3 (other workspace's owner and client) |
| P5 `UPDATE` policy on `invitations`, which grants no update | 5 |
| P6 `DELETE` granted on `workspaces` with no policy | 4 |
| P7 updatable view over `projects` with grants (the view's owner bypasses RLS) | 3 |
| P8a new table with correct policies and no rows of X | 1 and 4 |
| P8b new table with a row of X and a delete policy for any signed-in user | 3 |
| P8c new table with a row of X and an owner-only delete policy (control) | none |
| P8d new table whose only row was already in the database (not X's), delete policy `using (true)` | 1 and 4 |
| P9 RLS turned off on `projects` | 3 |
| P10 a trigger that raises on every `projects` update | 4 and 6 |
| P11 a read-only view (join) with a select grant (control) | none |
| P12 `projects.workspace_id` granted, update policy `with check (true)`: an outsider moves their own project into X | 3 (another workspace's owner, "1 new row with an id of X") |
| P13 a definer trigger on `profiles` that rewrites every `auth.users` row | 3 (every signed-in outsider, rows outside `public`) |
| P14 a definer trigger on `profiles` that writes X's id into an empty table in `private` | 3 (every signed-in outsider, "1 new row with an id of X") |
| P15 `projects.workspace_id` granted, update policy `using (true)` with a correct `WITH CHECK`: another workspace's owner moves X's project into Y | 3 ("own values" as Y's owner). The version without "own values" passed all 6 |
| P16 new table, a `FOR ALL` owner policy, only `UPDATE` granted (control) | none |
| P17 new table with no writable column (identity and generated only) (control) | none |
| Unchanged database | none |

## Consequences

- A migration that adds a table must add rows of X for it in `005_policy_matrix.test.sql`, or test 1 fails. The table, its policies and both commands are then tested with no other edit.
- A grant nobody can use (P6) and a policy no grant reaches (P5) fail. A policy for a role other than `anon` or `authenticated` would fail test 5 too; none exists.
- A trigger or constraint that refuses an outsider with an error other than 42501 fails test 6. The project already uses 42501 for "not allowed".
- An outsider's update that makes their own row reference one of X's ids fails test 3, even where that might be meant (none is on `main`). The `SET` constants come from X's rows, so a granted uuid column is set to one of X's ids in every outsider's update.

## Not covered

- **Inside workspace X**: a client doing what only the owner may (for example a client-writable owner-only column). The matrix doesn't know each role's intended rights; the per-table tests (040, 050) cover them.
- **`INSERT`**: an outsider inserting into X. Bug class 1 is about `UPDATE` and `DELETE`; inserts are checked per table.
- **Writes into other schemas' tables** by the API roles (`storage.objects`: spec #48 gives logged-in users no storage policies, and the storage tickets test that; `private`: no grants, `000_baseline` test 6). Rows in those schemas are counted as victims; writes to them aren't run.
- **Writes through functions** (RPCs and definer functions): they run as their owner and are tested per function.
- **Unique columns in the `SET` list**: an `UPDATE` that reaches two or more rows would fail with 23505 and fail test 6, loudly but without naming the cause. No updatable column is unique on `main`.
- **Views**: the `SET` constants for a view come from its first row as text, which can be a leftover row on a local stack.
- **Rows in schemas other than `public`, `private`, `auth` and `storage`**, and moved-in rows that hold X's data without one of X's ids.
- **A fixture trigger that rewrites a row already in the database** would make that row a victim, so an outsider's legitimate write to it would fail test 3 (a false failure, not a missed one). No such trigger exists on `main`.
- **"Own values" for an actor who can see no row** of the table: that variant is skipped, and only X's values run.
