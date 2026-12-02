# 0046. The text rule on the names people type and the invitation email

- Status: Accepted (2026-12-02). Issue #79 (spec #48, follow-up of #52 and [ADR 0045](0045-text-column-gate.md)). Built as migration `20261202000000_text_rule_on_names.sql`, tested by `supabase/tests/database/110_name_text_rule.test.sql`.

## Context

ADR 0045's gate allowlisted four columns people type that predate the rule ([ADR 0039](0039-one-text-rule.md)): `profiles.display_name`, `workspaces.name`, `projects.name` and `invitations.email`. They had length checks only, so a name could hold a bidi control (U+202E shows text in another order than it is stored), a control character, a line feed, or start or end with an invisible character.

## Decision

1. **One plain, validated constraint per column**, named `<table>_<column>_text`: `display_name` 0 to 80 (it starts as `''`), `workspaces.name` 1 to 80, `projects.name` 1 to 120, `invitations.email` 3 to 254, all single line. The bounds are the old ones.
2. **The old length-only checks on the three names are dropped.** `valid_text` counts the same characters (`char_length`, code points) with the same bounds, so each column's limits live in one place. The email keeps its own check (lower case and length), and `create_invitation` keeps its address pattern.
3. **`authenticated` gets execute on `private.valid_text`.** A check constraint runs its function as the writing role, and `authenticated` writes `profiles.display_name`, `workspaces.name` and `projects` (insert, rename, status) directly. Without the grant those writes fail with 42501 (measured: `100_text` tests 6 and 7 before the grant). The function reads no data and only answers whether text passes; `private` is not exposed through the Data API, so the grant adds nothing reachable from outside a write. 000_baseline test 5 and `100_text` test 3 now list it.
4. **Existing rows: plain constraint, not `NOT VALID` plus a cleanup.** Measured 2026-12-02 with read-only SQL: porchlet-test has 0 rows in all four tables (and 0 users); the local stack starts empty. A validated constraint is the only shape 006 accepts, and on a database with a row the rule refuses the migration stops with 23514 and changes nothing (one transaction), so the problem is seen, not hidden. No data change, so no `-- data-change` marker (#56).
5. **The app answers a refused write with the form's own message, by constraint name.** `CHECK_ERRORS` in `src/lib/db-errors.ts` maps `workspaces_name_text`, `projects_name_text` and `invitations_email_text` to the workspace name, project name and email messages; `dbErrorCode` reads the name from Postgres's message (`... violates check constraint "<name>"`). Any other check violation stays unmapped, so it is logged by code and gets the general error (a bug, not the user's input). `e2e/db-error-keys.spec.ts` checks each mapped name is added by a migration. The two name messages now say "without hidden or control characters", since a refused name can be within its length. Status: this ADR amends ADR 0039 (decision 3 above).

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

## Review

`/code-review` (high) on the first version: a per-action `invalid` option answered every 23514 with the form's message and left it unlogged; the name messages spoke only of length; ADR 0039 wasn't marked amended; a stale `nameProblem` comment. All fixed (the mapping by constraint name, tests committed first and shown failing). Not taken: a pre-check in the migration that lists breaking rows. No instance has data yet (porchlet-test has none, there is no public release), and the validated constraint already stops the migration.

## Not covered

- Display names have no form yet; only the database test covers them, and `profiles_display_name_text` is not in `CHECK_ERRORS`.
- Under a translated `lc_messages` the constraint name isn't read, and the forms answer with the general error (logged).
- The browser's own email check stops a non-ASCII address first; the E2E posts that form without it, as a script could.
