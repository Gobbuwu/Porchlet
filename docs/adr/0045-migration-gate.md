# 0045. Migrations on main never change, and a new migration that changes existing rows says so

- Status: Accepted (2026-12-01). Issue #56 (spec #48, gate ticket M3 8, bug class 9 in project file `porchlet-m3-replan/bug-classes.md`).

## Context

Bug class 9: a migration is both a schema change and, sometimes, a change to rows that already exist, and it was edited after it ran somewhere. Past cases: the session-limit migration shortens `not_after` on every existing session (M1); a migration edited in place (M2, recorded under Gaps); a migration that rewrote stored names with no record (M3 review); hosted porchlet-test needed fix-ups 1 to 7 because each push changed one migration (M3). A database that already ran a migration never runs it again, so an edit reaches new installs only and the two drift apart; and a data rewrite on a self-hosted install can't be undone.

## Decision

`scripts/ci/migration-gate/gate.py` in the **Lint and types** job (required on `main`), on pull requests, with `--base` the PR's base commit (the job checks out the merge commit with full history). Standard-library Python, reusing the lock lint's tokenizer (ADR 0044).

1. **Immutable.** A file in `supabase/migrations/` at the merge base, or on `main`'s tip, must be byte-for-byte and mode-for-mode the same at head. A rename is a delete. Fix a shipped migration with a new one.
2. **Order and names.** A new file is named `<14 digits>_<lower_snake>.sql` and sorts after every migration on `main`: the CLI skips an older-dated migration on a database that already ran the later ones. The `main` ruleset requires branches to be up to date, so CI runs again after another migration lands.
3. **Marked data changes.** In a new migration, every statement that runs at migration time (function bodies don't) and writes rows fails unless the change carries `-- data-change: ADR NNNN [why]`, naming an ADR that exists, which records why the change is safe and the owner's OK. Writes: `insert`, `update`, `delete`, `truncate`, `merge` (also inside `with` and `do` blocks), `drop table`, `drop column`, a column type or generation-expression change, a `cascade` that isn't a foreign key action, `drop extension`, `drop owned`, an enum value rename, a sequence restart. Inserts count because a trigger on an existing table can change other rows; the one exemption is an insert into a table this file created earlier, by the same schema-qualified name, at top level, not temp or `if not exists`, with no trigger or rule on it yet. Code the gate can't see fails the same way: a top-level `select` other than `set_config`, `call`, `alter extension ... update`, and inside DML, `do` blocks, `alter table` and `create table as`: `execute`, `perform`, a schema-qualified call outside `pg_catalog`, or an unqualified call of a function some migration defines. So does a top-level statement the gate doesn't know (`explain`, `copy`, `refresh`, ...). A marker goes on a line after the previous change (or the previous statement's end) up to the change's own line, or, for a statement's last change, up to the statement's end; one marker per change. A marker with nothing to excuse, a malformed one and one naming a missing ADR fail. A `begin atomic` body fails (the gate can't split it; write it dollar-quoted).

Per change, not per file as the ticket first said: a file-wide marker would also excuse a second, unreviewed rewrite in the same file. Inserts and rewrites of tables created in the same file count too (the ticket named only rows of earlier tables): `/code-review` showed that "created in this file" can be a temp table or `search_path` shadowing a real one, a create that a `do` block may skip, or a new table whose `cascade` reaches old ones, so only plain inserts keep the exemption.

## Options

| Option | Cost | Coverage |
|---|---|---|
| Text check on the migration (chosen) | about 900 lines with tests; under 0.1 s; no database | The statement kinds listed; what it can't see fails closed (code, unknown statements) |
| Run new migrations on the local stack and diff the rows of every existing table before and after | a database in the Lint job, or a new step in the Database job; seed data needed in every table to see a change | Any change the seed data shows, including those made by functions and triggers; misses rows the seed doesn't have |
| Grep for `update`/`delete`/`truncate` | a few lines | Flags function bodies and policies (`for update`); misses `drop column`, `cascade`, upserts, code |

The text check was chosen: it runs where the other lints run and fails closed on what it can't read. The row-diff option is the follow-up if a change through code or triggers ever gets past it (see Consequences).

## Evidence

Linux amd64, Python 3.13.18, git 2.43.0. Raw outputs in project files `porchlet-m3/t56-migration-gate/`.

| Check | Result |
|---|---|
| Self-test before the code (tests committed alone first) | 21 tests, all failing (no `gate.py`); after: 21 of 21 |
| `/code-review` (high) on the first version | 10 findings, 8 real bypasses, each confirmed by running the gate: a temp table or a changed `search_path` shadowing an existing table, a table created in a `do` block's `if not exists` branch, `do`-block upserts after `in`/`then`/`else`, calls inside top-level DML, one marker covering several changes in a `do` block, `truncate ... cascade` on a new table and `alter type ... cascade`, quoted schemas and `open ... for execute`, `refresh` and `alter extension update`; plus a crash on a one-word `drop` and unverified items. New tests for each committed first (7a8a786) and shown failing (24 failures, 3 errors); after the fix 23 of 23, with 102 SQL cases and 18 git cases |
| The 14 migrations on `main`, expected findings listed by hand from a grep | exactly 2: `20261124010000_session_limits.sql:85` `update auth.sessions` (the M1 case above) and `20261125030000_invite_cleanup.sql:72` `select cron.schedule(...)` (pg_cron replaces a job of the same name) |
| Every first-parent commit on `main` checked against its parent | the same 2 findings, in the PRs that added them (#19, #30); no edited, deleted or out-of-order migration, matching `git log --diff-filter=MDR -- supabase/migrations` (empty) |
| Planted edit of an old migration on `main` (one comment line) | `edited`, exit 1 |
| Planted `update public.workspaces` in a new migration | `data-change`, exit 1; with `-- data-change: ADR 0044` on the line before, exit 0 |

## Consequences

- Existing migrations need nothing: the two findings are in files that can't change, and the gate checks only new ones.
- Out of scope by design, each pinned by a test case: expressions the migration doesn't run on existing rows (a `create table` column default, policies, views, trigger and function bodies), `check (...)` expressions (a check must not write), and unqualified calls of functions no migration defines (built-ins and extension functions; extensions with side effects, such as `cron` and `net`, live in schemas that need qualifying). A function called through a statement the gate already flags (the insert into an existing table, the `select`) needs the marker anyway.
- A migration edited inside a PR after it was applied to porchlet-test isn't caught (it isn't on `main` yet; pinned by `test_edit_then_revert_passes`). Hosted test databases get a fix-up for each push, as before.
- `-- data-change` needs an ADR, so a data rewrite always has a written reason and the owner's OK.
