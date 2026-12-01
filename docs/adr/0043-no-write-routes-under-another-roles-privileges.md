# 0043. Gate B fails on writes that check table privileges as another role

- Status: Accepted (2026-12-01). Gobbu's `/review-critical` of PR #74, finding 2. Built in `supabase/tests/database/000_baseline.test.sql` (test 29, tests 66 to 78). Amends [ADR 0038](0038-catalog-gates-for-definer-and-writer-grants.md), whose named gaps listed "writes through updatable views".

## Context

Gate B (ADR 0038) counts a role as a writer of a table only if it holds a privilege on the table or a parent. Two kinds of write reach a table with another role's table privileges, while the table's checks, defaults, indexes, trigger WHEN clauses and policies still run as the writer:

- an auto-updatable view without `security_invoker`: Postgres checks the base table's privileges as the view's owner;
- a rule: its actions are checked as the rule's owner (the owner of the table or view it is on).

Measured on the local stack (PostgreSQL 17.12, `main` 6ba44c3, project files `porchlet-m3/gate-b-views/repro-run1.txt`): over a table with `check (private.valid_text(...))`, `authenticated` writing through such a view, through a view over that view, through a rule on a table it may insert into, and through an instead rule on a join view each got `permission denied for function valid_text`, and gate B reported 0 rows. Two more instances of the same class turned up in the measurement: gate B did not look at views at all, so a view's own query (its `WHERE`) and a view's column default, which run as the role using the view, were not checked either (`permission denied for function` on select and insert, gate B empty).

## Options

Both built as prototypes of the gate and run on 12 planted cases, each with the real write as `authenticated` as the known answer (`porchlet-m3/gate-b-views/measure-run2.txt`, `cases.txt`). Both also add views to gate B's relations, which caught the view query and view default cases (V5a, V5b, V6).

| | 1. Count route writers | 2. Forbid the routes (chosen) |
|---|---|---|
| How | Follow each view's `_RETURN` rule and each rule's actions back to the tables they write, and count the grantees of the view or rule's relation as writers of those tables | Fail on any view without `security_invoker` that a non-owner can write, and on any rule |
| Real gaps caught (7: view, nested view, rule on table, rule on view, view query x2, view default) | 7 | 7 |
| False reports on a write that works | 1: a policy on the base table is reported for a write through the view, but Postgres picks policies for the view's owner, who bypasses RLS, so it never runs (P1) | 0 |
| Shapes refused that work today | none | a writable view without `security_invoker` (C1); a view meant only for reading, because Supabase's default privileges give `service_role` every privilege on a new public view (C3) |
| Catalog reads | needs each rule action's command type, which only the undocumented `pg_node_tree` text holds (`:commandType N`); counts every relation a view or rule names, read or written | `pg_relation_is_updatable`, `reloptions`, `pg_rewrite`, privileges: all documented |
| Size | +40 lines in `writer_gaps` | +22 lines, a separate view |
| Run time on `main` (5 runs, median) | 8.3 ms | 5.7 ms (gate B today: 5.0 ms) |

All options measured on the local stack. Hosted Supabase not measured: the gate is a pgTAP test that runs only on the local stack.

## Decision

Option 2. It catches every measured gap with no false report on real behaviour, reads only documented catalog functions, and keeps gate B's one rule intact: a writer of a table holds a privilege on it or on a parent. Option 1 would make gate B model which role Postgres checks at each hop (views over views, rules on views, policies picked per owner), the kind of area where reviews kept finding bugs; its rule-command parsing could break silently on a Postgres upgrade.

So, in `public` and `private`:

- A view that any role other than its owner can write (insert, update or delete, where Postgres can do that write automatically or through a rule) must have `security_invoker = true`. Then Postgres checks the base table's privileges and policies as the writer, which gate B already counts. Supabase's own advisor flags views without it ([lint 0010, security_definer_view](https://supabase.github.io/splinter/0010_security_definer_view)).
- No rules (other than a view's own `_RETURN`). Use a trigger.
- A view written through an `INSTEAD OF` trigger is allowed: its function is security definer (gate A), so what it writes runs as its owner (test 74).
- Views are checked like tables: their query and column defaults are expressions run by the role using the view.

## Evidence

- Tests first: tests 66 to 78 were committed alone and failed (`write_route_gaps` missing; `porchlet-m3/gate-b-views/tests-first-run.txt`). With the gate, two expected sets were short by real rows and were corrected in their own commit (called out in the PR): `zz_gate_vr` is also a view `authenticated` can write (its instead rule counts for `pg_relation_is_updatable`), and Supabase's `supabase_read_only_user` and `supabase_etl_admin` read `zz_gate_vq` through `pg_read_all_data` (measured: `permission denied for function`).
- Each gate rule mutated fails a test (8 mutants: views not checked, `security_invoker` views counted, rules allowed, owner counted, inserts ignored, any grant counted, view query skipped, `INSTEAD OF` triggers counted; `porchlet-m3/gate-b-views/mutants.txt`).
- `main` has no views and no rules, so test 29 still passes; full pgTAP 442 tests pass.

## Consequences

- A migration that adds a writable view without `security_invoker`, or any rule, fails test 29 with the view or rule named.
- A simple view in `public` meant for reading still needs `security_invoker = true` (or `service_role`'s write privileges revoked), because of the default privileges.
- Gate B's rule-action handling stays (defence in depth, and its tests stay unchanged), though rules now fail the gate.

## Not covered

- Writes made inside an allowlisted invoker function or by dynamic SQL (already named in ADR 0038).
- Foreign key actions (`ON DELETE SET DEFAULT` and the like) run as the referencing table's owner, not the writer: not measured here, and none exist with a non-built-in default on `main`.
- Materialized views (not writable) and foreign tables (none) are not routes the gate checks.
