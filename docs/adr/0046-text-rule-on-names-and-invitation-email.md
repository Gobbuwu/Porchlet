# 0046. The text rule on the names people type and the invitation email

- Status: Accepted (2026-12-02). Issue #79 (spec #48, follow-up of #52 and [ADR 0045](0045-text-column-gate.md)). Built as migration `20261202000000_text_rule_on_names.sql`, tested by `supabase/tests/database/110_name_text_rule.test.sql`.

## Context

ADR 0045's gate allowlisted four columns people type that predate the rule ([ADR 0039](0039-one-text-rule.md)): `profiles.display_name`, `workspaces.name`, `projects.name` and `invitations.email`. They had length checks only, so a name could hold a bidi control (U+202E shows text in another order than it is stored), a control character, a line feed, or start or end with an invisible character.

## Decision

1. **One plain, validated constraint per column**, named `<table>_<column>_text`: `display_name` 0 to 80 (it starts as `''`), `workspaces.name` 1 to 80, `projects.name` 1 to 120, `invitations.email` 3 to 254, all single line. The bounds are the old ones.
2. **The old length-only checks on the three names are dropped.** `valid_text` counts the same characters (`char_length`, code points) with the same bounds, so each column's limits live in one place. The email keeps its own check (lower case and length), and `create_invitation` keeps its address pattern.
3. **`authenticated` gets execute on `private.valid_text`.** A check constraint runs its function as the writing role, and `authenticated` writes `profiles.display_name`, `workspaces.name` and `projects` (insert, rename, status) directly. Without the grant those writes fail with 42501 (measured: `100_text` tests 6 and 7 before the grant). The function reads no data and only answers whether text passes; `private` is not exposed through the Data API, so the grant adds nothing reachable from outside a write. 000_baseline test 5 and `100_text` test 3 now list it.
4. **Existing rows: plain constraint, not `NOT VALID` plus a cleanup.** Measured 2026-12-02 with read-only SQL: porchlet-test has 0 rows in all four tables (and 0 users); the local stack starts empty. A validated constraint is the only shape 006 accepts, and on a database with a row the rule refuses the migration stops with 23514 and changes nothing (one transaction), so the problem is seen, not hidden. No data change, so no `-- data-change` marker (#56).
5. **The app answers a refused write with the form's own message.** `dbErrorCode(error, invalid)` maps 23514 to the message the action names (`invalid` on a workspace action): workspace name, project name (create and rename), and invitation email. Without one, a 23514 stays the general error and is logged by code. The form messages are unchanged.

## Options

| Option | Rows that break the rule | Cost |
|---|---|---|
| Plain validated constraint (chosen) | migration fails loudly; none exist today | none |
| `NOT VALID`, clean up, then `VALIDATE` | rewritten in the migration | a data change in a migration (#56 marker), and a rewrite rule for names people chose; fails 006 until validated |
| App-side copy of the rule in TypeScript | not touched | two rules to keep in step; a direct API write skips it |

## Evidence

Local stack (Linux amd64 cloud container, Docker 29.9.3, cgroup v1, PostgreSQL 17.12, Supabase CLI 3.2.0), 2026-12-02. Raw runs: project files `porchlet-m3/t79-text-rule-columns/`.

- Tests first (commit 45ef655): `110_name_text_rule` fails 9 of 17, `006` test 1 lists the four columns, `000_baseline` test 5 and `100_text` tests 3, 6, 7 fail. After the migration all pass.
- E2E (Chromium): the new test fails before the app change with "Something went wrong. Try again." on the workspace form (`workspace create failed: code=23514` in the server log), and passes after it.

## Not covered

- Display names have no form yet; only the database test covers them.
- The browser's own email check stops a non-ASCII address first; the E2E posts that form without it, as a script could.
