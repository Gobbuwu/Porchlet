# 0047. Migrations on main never change, and a new migration that writes rows says so

- Status: Accepted (2026-12-02). Issue #56 (spec #48, gate ticket M3 8, bug class 9 in project file `porchlet-m3-replan/bug-classes.md`).

## Context

Bug class 9: a migration is both a schema change and, sometimes, a change to rows that already exist, and it was edited after it ran somewhere. Past cases: the session-limit migration shortens `not_after` on every existing session (M1); a migration edited in place (M2, recorded under Gaps); a migration that rewrote stored names with no record (M3 review); hosted porchlet-test needed fix-ups 1 to 7 because each push changed one migration (M3). A database that already ran a migration never runs it again, so an edit reaches new installs only and the two drift apart; and a data rewrite on a self-hosted install can't be undone.

## Decision

`scripts/ci/migration-gate/gate.py` in the **Lint and types** job (required on `main`), on pull requests, with `--base HEAD^1`: the job checks out the PR merged into `main` (with full history), and the step first checks that HEAD is that merge commit. Standard-library Python, reusing the lock lint's tokenizer (ADR 0044).

1. **Immutable.** A file in `supabase/migrations/` at the merge base, or on `main`'s tip, must be byte-for-byte and mode-for-mode the same at head. A rename is a delete. Fix a shipped migration with a new one.
2. **Versions and names.** A new file is named `<14 digits>_<lower_snake>.sql`, and its version (the 14 digits) is above every version on `main` and not shared with another new file: the CLI keys migrations by version and skips or refuses an older or reused one on a database that already ran the later ones. The `main` ruleset requires branches to be up to date, so CI runs again after another migration lands.
3. **Marked data changes, by allow-list.** In a new migration, each top-level statement passes unmarked only in a form known not to write rows or run code on them: create/alter/drop of functions, procedures, triggers, policies, views, types, domains, schemas, sequences, indexes and plain tables; grants, revokes, comments, `set`, `lock`, `create extension`; `select set_config(...)`; `alter table` actions on a list (add column or constraint, drop constraint, column defaults and not-null, identity add or drop, RLS and trigger switches, owner, rename, set schema and storage options). Everything else needs `-- data-change: ADR NNNN [why]`, naming an ADR that exists, which records why the change is safe and the owner's OK: any `insert`, `update`, `delete`, `truncate`, `merge`, `with`, `do`, `call`, `copy`, other `select`, `create table as`, materialized views, `drop table`, `drop column`, column type, expression or identity changes, partition attach or detach, inheritance, a `cascade` that isn't a foreign key action, `drop extension`, `drop owned`, enum value renames, type attribute drops or changes, sequence restarts, `alter extension ... update`, `validate constraint`, and any statement or form the gate doesn't list. Calls in expressions a statement runs on existing rows (`alter table` and `alter domain`, `check` included, and indexes) need a marker unless they are `pg_catalog.`-qualified or an unqualified built-in on a short list (`now`, `lower`, `char_length`, `gen_random_uuid`, ...) in a file that doesn't set `search_path`. PostgreSQL doesn't make a check expression read-only, so a check that calls `private.valid_text` on an existing table needs a marker too (it can also fail on rows already there). The marker goes on the statement's lines or the lines between it and the previous statement, one per statement; a marker with nothing to excuse, a malformed one and one naming a missing ADR fail. A `begin atomic` body fails (the gate can't split it; write it dollar-quoted).

Every insert counts, including into a table the same file created: `/code-review` showed that a "new table" can be a temp table or `search_path` shadowing a real one, a create a `do` block may skip, a partition whose rows land in an old table, or a table whose defaults or triggers run code. Per statement, not per file as the ticket first said: a file-wide marker would also excuse a second, unreviewed rewrite. A `do` block is one statement and one marker: the gate doesn't read plpgsql.

## Options

| Option | Cost | Coverage |
|---|---|---|
| Allow-list of safe statement forms (chosen) | about 900 lines with tests; under 0.1 s; no database. Seed inserts and `do` blocks need a marker and an ADR | Anything not on the list fails closed; the list is what a review has to keep right |
| Deny-list of writing statements (the first two versions) | about the same | Two `/code-review` rounds found 17 bypasses (`do` bodies, created-table exemptions, cascades, materialized views, index expressions, identity restarts, a reused version, ...): each fix left the next form open |
| Run new migrations on the local stack and diff the rows of every table before and after | a database in the Lint job or a Database-job step; seed data in every table | Any change the seed data shows, including through functions and triggers; misses rows the seed doesn't have |

The allow-list was chosen: it runs where the other lints run, and what it doesn't know fails.

## Evidence

Linux amd64, Python 3.13.18, git 2.43.0. Raw outputs in project files `porchlet-m3/t56-migration-gate/`.

| Check | Result |
|---|---|
| Self-test before the code (tests committed alone first, e0c2605) | 21 tests, all failing (no `gate.py`); after: 21 of 21 |
| `/code-review` (high), round 1 | 8 real bypasses and a crash, each confirmed by running the gate. Tests first (7a8a786, 24 failures and 3 errors), fixed in 5759b84 |
| `/code-review` (high), round 2 | 9 more bypasses of the deny-list. Remodelled as an allow-list, tests first (c984d99, 30 failures), then the code: 25 of 25 |
| `/code-review` (high), round 3 | 7 holes in the allowed forms: `create table ... as` after a column list, `with` or `using`; an identity `restart` after another option; extra calls next to `set_config`; `delete`/`update` as object names before `cascade`; quoted or renamed functions and a quoted `search_path`; `check` calls on existing rows. Tests first (dc5f051, 19 failures), then: 24 of 24 (130 SQL cases, 20 git cases); unqualified calls now pass only from a built-in list, not "not defined by a migration" |
| The 15 migrations on `main`, expected findings listed by hand from their top-level statements | exactly 8: two seed inserts into new tables (`private.instance`, `private.session_limits`), `update auth.sessions` (the M1 case above), `select cron.schedule(...)`, and the 4 `check (private.valid_text(...))` constraints PR #82 added to existing tables (each validates the rows already there, and fails the migration on one that breaks the rule) |
| Every first-parent commit on `main` checked against its parent | the same 8, in the PRs that added them (#2, #19, #30, #82); no edited, deleted or out-of-order migration, matching `git log --diff-filter=MDR -- supabase/migrations` (empty) |
| Planted on a copy of `main` | an edit of an old migration: `edited`, exit 1; an unmarked `update public.workspaces`: `data-change`, exit 1, and exit 0 once marked; a new file reusing `main`'s last version: `out-of-order`, exit 1 |

## Consequences

- Existing migrations need nothing: their 8 findings are in files that can't change, and the gate checks only new ones. New seed inserts, bucket inserts and `do` blocks carry a marker naming their ADR.
- Allowed on purpose, each pinned by a test case: column defaults and checks in `create table` (no rows yet), policies, views and function bodies (not run by the migration), `create extension` (its install script creates its own objects), and the listed built-ins while `search_path` is unchanged.
- A migration edited inside a PR after it was applied to porchlet-test isn't caught (it isn't on `main` yet; pinned by `test_edit_then_revert_passes`). Hosted test databases get a fix-up for each push, as before.
- A new statement form needs a line in the allow-list (and a test) before it passes unmarked.
