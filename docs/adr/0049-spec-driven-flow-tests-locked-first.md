# 0049. Spec-driven development in 9 steps, with tests locked before code

- Status: Accepted (2026-12-05, Gobbu: "are we doing spec driven development? we should do it if we're not" and "we should plan everything, and lock in tests before we do any coding"). Process in [docs/process.md](../process.md). Applies to the rest of M3 (spec #48) and all later milestones.

## Context

M3's tickets already asked for "failing tests committed alone first and shown failing; code added without editing them" (for example #63). That held inside one PR: the tests and the code were reviewed and merged together, so nothing stopped a later commit in the same PR from changing a test to fit the code, and "shown failing" was a claim in a PR description, not a CI result. PR #86 (#62) lists test changes made after its failing-test commit; each was called out, but the rule depended on the author noticing. Spec #48 also drifted from ADR 0036 (`can_delete_file`/`delete_file` became `start_delete`/`finish_delete`, `finish_upload` and the `state` column were added) and was not updated, so a ticket's criteria could point at a design that no longer held.

## Options

| Option | Cost | Coverage |
|---|---|---|
| **A. Locked folders plus a CI gate (chosen)** | Two PRs per ticket (tests, then code); a locked test that turns out wrong needs its own PR first | Tests are reviewed and merged before code; CI proves each locked test fails on `main`; the gate proves the code PR changed no test except moving locked ones intact |
| B. Keep the in-PR rule (failing commit first) | None | Relies on the author and reviewer reading commit order; no CI check |
| C. Tests on `main` marked skip / `todo` / `test.fail()` | One marker per test | pgTAP `todo` doesn't stop a file that errors (a missing table aborts the file, which the count check then fails on `main`); a Playwright `test.fail()` is per test and is removed by an edit the gate can't tell from any other edit |

## Decision

0. Work follows nine steps, with a [constitution](../constitution.md) over all of them: Specify, Clarify, Plan, Checklist, Tasks, Analyze, Test, Implement, Converge (the flow Gobbu chose on 2026-12-05; [process.md](../process.md)). Steps 1 to 4 and 7 end in a review gate (roles PO, PO, Tech lead, QA, QA), self-reviewed under full autonomy and recorded on the spec issue or PR. Steps 5, 6, 8 and 9 are the AI's alone. Unclear in 5 or 6 goes back to 2; missing code at 9 goes back to 8.
1. Every milestone has a spec issue with numbered sections; tickets carry acceptance criteria that name a spec section and the test or record that proves each one. When an ADR changes a spec, the spec is updated in the same PR (ADR wins).
2. Tests for a ticket merge first, in a test-only PR, under `locked/` folders (`supabase/tests/locked/`, `e2e/locked/`, `scripts/ci/locked/<tool>/`, `supabase/tests/locked/race/`). The live runs don't see them: pgTAP runs `supabase/tests/database` only, Playwright ignores `**/locked/**`, the race check sources `supabase/tests/race/` only.
3. `scripts/ci/locked-must-fail.sh` runs each locked gate self-test, each locked pgTAP file and the locked Playwright specs (Chromium) and fails if any of them passes.
4. `scripts/ci/test-lock/gate.py` (Lint job, pull requests, `--base HEAD^1`): a PR that changes code may change tests only by moving a locked test byte for byte to its live folder. The owner's label `test-change-approved` turns findings into notes; only Gobbu adds it.

## Consequences

- Each ticket is two PRs. A wrong locked test costs a test-only PR before the code PR.
- Gate scripts are code; their self-tests are tests, so a new gate's self-test merges first too.
- Locked race rows can't be shown failing in CI (the race matrix fails on any unknown function anyway); their review is by reading.
- PR #86 predates this ADR; it needs the owner's label or a split.
