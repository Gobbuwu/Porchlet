# 0045. Every text column in `public` and `private` carries the text rule or a reviewed allowlist entry

- Status: Accepted (2026-12-01). Issue #52 (spec #48, gate ticket M3 4, bug class 4 in project file `porchlet-m3-replan/bug-classes.md`). Built as `supabase/tests/database/006_text_columns.test.sql`.

## Context

Bug class 4: text input checked by hand-kept character lists, so each input refused a different set (no-break spaces, C1 controls, format characters, emoji with U+FE0F, CRLF ends; see the bug-class table). PR #72 built the one rule, `private.valid_text` (ADR 0039), but nothing made a new column use it: a migration could add a name or comment column with only a length check and every test would pass.

## Decision

A pgTAP catalog gate, run with the rest of the database suite:

1. **Which columns.** Every column of a table, partitioned table or foreign table in `public` or `private` whose values can hold text: any type outside a reviewed non-text list (numbers, dates and times, intervals, booleans, enums, network, geometric and bit types, `uuid`, `bytea`), directly or through a domain, array element, range subtype or composite attribute. So `json`, `xml` and extension types such as `hstore` count as text without being named. `bytea` counts as binary. The ticket asked for columns `authenticated` can write directly or through a definer function. The catalog doesn't record which function writes which column, so the gate takes every such column in both schemas and fails closed; columns no one types go on the allowlist with that reason.
2. **What counts as the rule.** The column's own type is a string type (`text`, `varchar`, `char`, or a domain over one): the rule can't see the strings inside `json`, an array or a composite, so those columns can only be allowlisted. Then a validated check constraint on a table (Postgres doesn't enforce checks on a foreign table) that names only this column and whose text (`pg_get_constraintdef`) is exactly `check (private.valid_text(col, min, max, multiline))` or `check (col is null or private.valid_text(col, min, max, multiline))`, with whole-number literals and a boolean literal, and that depends on `private.valid_text(text, integer, integer, boolean)` itself (`pg_depend`), not a lookalike. Other checks may sit beside it. Any other shape fails, which can over-report; the fix is one plain constraint per column.
3. **The allowlist** lives in the test, one row per column with a reason. Test 2 fails on an entry with no reason, for a column that isn't a text column, or for one that has the rule (stale).

## Options

| Option | Catches a new column without the rule | Cost |
|---|---|---|
| Catalog gate over constraint text and dependencies (chosen) | yes, from the catalog, no list to keep | can over-report on unusual shapes (fail closed) |
| Behaviour probe: insert a bad value into each column | yes, and checks the rule really refuses | needs a valid row for every table (all other columns and foreign keys), per table fixture code |
| Domain type `porchlet_text` carrying the rule | only when the migration uses the domain; a plain `text` column slips past unless a gate checks the type | a gate is still needed |

The behaviour of the accepted shapes is still tested (tests 7 to 10 insert into a planted table).

## Evidence

Local stack (Linux amd64 cloud container, Docker 29.9.3, cgroup v1, PostgreSQL 17.12, Supabase CLI 3.2.0), 2026-12-01. Raw runs: project files `porchlet-m3/t52-text-columns/`.

- Tests first: the file was committed with the gate stubbed out; tests 3 to 5 failed.
- 22 mutants of the gate, one rule each: 20 fail a test. 2 survive because another rule already refuses the same plant: dropping the `convalidated` condition (the constraint text of a `NOT VALID` check ends in `NOT VALID`, so the shape match fails) and allowing several columns in one constraint (the shape match allows one column name). Both conditions are kept as defence in depth.
- `/code-review` found that the rule run on a column's text form (`private.valid_text(col::text, ...)`) counted for `jsonb` and arrays, and that `xml` was not seen as text. Both fixed (the list above, the string-type condition), with plants committed first and shown failing.
- Today's database: 7 text columns, all on the allowlist (3 names and an email address for issue #79, 2 fixed-list columns, 1 server-built rate-limit bucket).

## Not covered

- Text columns in other schemas (`auth`, `storage`): Supabase owns them.
- Text that a definer function writes into a non-text column (for example, inside a `bytea` or a uuid cast): not text at rest.
- Whether `min`, `max` and `multiline` fit the column: reviewed in the migration's PR.
