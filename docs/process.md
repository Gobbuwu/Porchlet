# How work is done: spec first, tests locked first

Decided by Gobbu on 2026-12-05 ("we should plan everything, and lock in tests before we do any
coding"); recorded in [ADR 0048](adr/0048-spec-first-tests-locked-first.md). It applies to the rest
of M3 and every later milestone. The test lock gate (`scripts/ci/test-lock/gate.py`) enforces step
4 in CI.

## The steps

1. **Spec.** Each milestone, or each large area of one, has a spec issue (template "Spec"):
   problem, user stories, decisions, testing decisions, out of scope, unverified items. Its
   sections are numbered (S1, S2, ...) so tickets and tests can point at them. A spec changes only
   by editing it in place with a dated "Changed" line that names the ADR or the owner's answer
   behind the change. When an ADR changes what a spec says, the ADR wins and the spec is updated in
   the same PR that adds the ADR.
2. **Tickets.** The spec is cut into ticket issues (template "Ticket"). Every ticket has acceptance
   criteria; each criterion names the spec section it comes from and the test (or recorded
   measurement) that proves it. A ticket with no testable criterion is not ready.
3. **Tests, locked.** For each ticket, a **test-only PR** adds the tests that prove its criteria,
   in a `locked/` folder: `supabase/tests/locked/` (pgTAP), `e2e/locked/` (Playwright),
   `scripts/ci/locked/<tool>/` (gate self-tests), `supabase/tests/locked/race/` (race matrix rows).
   CI runs the locked pgTAP files, Playwright specs and gate self-tests and requires **each one to
   fail** on `main`
   (`scripts/ci/locked-must-fail.sh`), so a test that can't fail can't be locked. The PR is reviewed
   against the ticket's criteria, then merged. From then on the tests are the contract.
4. **Code.** The implementation PR adds the code and moves each of its locked tests, byte for byte,
   to the live folder (`git mv supabase/tests/locked/X supabase/tests/database/X`; `e2e/locked/X`
   to `e2e/X`; `scripts/ci/locked/<tool>/X` to `scripts/ci/<tool>/X`). It may not add, edit or
   delete any other test. The test lock gate fails the Lint job otherwise.
5. **Record.** The milestone's `docs/milestones/Mx.md` says what was built, how it was verified,
   and what is still unverified, as before.

## When a locked test is wrong

Stop coding. Open a test-only PR that fixes the locked test, says why in its description (the
spec section, the ADR or the measurement that shows the test was wrong), and get it merged first.
The implementation PR then moves the fixed test.

Only when that split is impossible (a test helper and the code it drives must change in one
commit), the owner adds the label `test-change-approved` to the implementation PR and re-runs its
Lint job; the gate then lists the test changes as notes. The PR description lists each one and why.
Only Gobbu adds that label; Claude sessions never do.

## What is a test, code or docs to the gate

- Tests: `supabase/tests/**`, `e2e/**`, `playwright*.config.ts`, `scripts/ci/db-race-check.sh`,
  `scripts/ci/**/test*.py`, `scripts/ci/test-*.sh`.
- Docs: `docs/**`, `*.md`, `LICENSE`, issue and PR templates.
- Code: everything else, CI workflows and gate scripts included.

A PR that changes no code may change tests freely. Dependabot PRs change no tests, so they pass.

## Tickets that are not code

Measurement, rollout and SiegeKit tickets (for example #65, #66, #67) have no locked tests. Their
criteria name the measurement or record that proves each one, and the record lands in the
milestone doc.

## Before this rule

PR #86 (#62, deletes) was opened on 2026-12-02 with its tests committed first inside the PR. It
predates this rule; Gobbu decides whether it merges with `test-change-approved` or is split.
