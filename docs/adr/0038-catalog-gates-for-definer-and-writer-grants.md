# 0038. Catalog gates for definer settings and writer grants

- Status: Accepted (2026-12-01). Issue #50, bug class 5 of the M3 re-plan (spec #48).

## Context

Grants and definer settings were checked through lists in each test file. A function a migration added but no test named went unchecked. That is how `private.valid_text` shipped executable by `authenticated` but not `service_role`. Its check constraint ran with the writer's grants, so every secret-key write to a checked table failed with `permission denied` (M3 PR 42, measured).

## Options

- A. Keep the per-file lists and add `service_role` to them. This repeats the cause: a new function or table is unchecked until someone lists it.
- B. Check only what issue #50 names: every function is definer with `search_path = ''`, and functions called by check constraints and policies are executable by the table's writers.
- C. As B, but cover every expression Postgres runs with the writer's grants, found by measuring each kind.

## Decision

C, as two pgTAP gates in `000_baseline` (tests 27 to 29), with planted cases (tests 30 to 65) that run each planted write as the role the gate names:

- **Gate A.** Every function in `public` and `private` is `security definer` with `search_path = ''`, or is on a reviewed invoker allowlist that still needs `search_path = ''`. Each allowlist entry needs a reason and must name an existing invoker function. Left out: extension members, range and multirange constructors Postgres generates (dependency type `i`), and aggregates, which can be neither definer nor `SET`.
- **Gate B.** Everything a write-time expression uses must be usable by every role that makes the expression run. That means execute on functions and operator functions, usage on sequences, and, for policies, select on other tables and columns they read.

Measured on PostgreSQL 17.12 (local stack; each is now an assertion). These run with the writer's grants:

- check constraints, column defaults, generated columns and index expressions
- trigger `WHEN` clauses, for the events the trigger fires on (delete too), and rule actions (functions only: a rule's own table writes use the owner's grants)
- domain checks (through domains, arrays, ranges and composites) and domain defaults
- policies, for every command, including subqueries on other tables

These do not:

- a trigger's own function
- a partition's own column default, a domain default under a column default, and a domain default inside an array, on a write through the parent
- policies, for `BYPASSRLS` roles, for the owner and roles inheriting it on a table that does not force RLS, and for a `NOINHERIT` member of a policy's role (Postgres matches policy roles and the owner by inherited privileges)

C costs about 270 lines of SQL and adds 39 tests. It closes the whole class rather than the two kinds the ticket named. Rule actions and policy subqueries fail in the same way as constraints (measured), so B would leave them open.

## Consequences

- A new function or table is checked without being listed. A gate failure names the table, expression, object and role.
- Mistakes the gates still miss (named gaps): calls made inside an allowlisted invoker function; a policy subquery on its own table (its references can't be told apart from the new row's in `pg_depend`); references bound at run time that leave no dependency, such as `nextval('seq'::text)` or dynamic SQL; writes through updatable views. None exist on `main` (measured on the local stack): the allowlist is empty; `public` and `private` hold no views and no rules; all 17 column defaults are built-ins or constants (`now()`, `gen_random_uuid()`, literals); every policy expression calls only `auth.uid()` and the three private helpers, with no subquery on a table.
- Each mutation of a gate rule fails the test (14 mutants, project files `porchlet-m3-gates/50/mutants.txt`).
- Writes through updatable views and rules: closed by [ADR 0043](0043-no-write-routes-under-another-roles-privileges.md). Gate B now fails on a view without `security_invoker` that a non-owner can write and on any rule, and checks views like tables.
