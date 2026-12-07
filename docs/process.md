# How work is done: the 9-step spec-driven flow

Decided by Gobbu on 2026-12-05: spec-driven development, plan everything first, and lock the tests
before any coding ([ADR 0049](adr/0049-spec-driven-flow-tests-locked-first.md)). It applies to the rest
of M3 and every later milestone. The [constitution](constitution.md) applies to every step.

```
1 Specify -> 2 Clarify -> 3 Plan -> 4 Checklist -> 5 Tasks -> 6 Analyze -> 7 Test -> 8 Implement -> 9 Converge
  (PO)         (PO)       (Tech lead)    (QA)        AI alone    AI alone     (QA)      AI alone        AI alone
 unclear in 5 or 6: back to 2.     code missing at 9: back to 8.
```

Claude does all nine steps. Five of them end in a **review gate**; the role in brackets is who
would sign. Under Gobbu's standing full autonomy (2026-12-01) Claude **self-reviews** each gate:
it re-reads the output against the gate's questions, fixes what it finds, and writes the sign-off.
Gobbu can overrule any gate at any time; a goal-changing choice still goes to him as a decision
card.

| # | Step | Output | Gate (reviewer role) | Gate questions |
|---|---|---|---|---|
| 1 | **Specify** | Spec issue (template "Spec"): problem, numbered user stories US*n*, decisions D*n*, testing decisions T*n*, out of scope, unverified | PO | Does it say what the feature must do, for whom, and what it won't do? |
| 2 | **Clarify** | "Open questions" in the spec, each answered (owner's answer, or a recorded default) before step 3 | PO | Is anything still ambiguous or two-ways readable? Are answers written into the spec? |
| 3 | **Plan** | ADRs and the milestone doc's plan: approach, technology, threat model, what is unverified and how it gets measured | Tech lead | Does the design meet every decision, the constitution and ASVS L2? Options and costs weighed? |
| 4 | **Checklist** | Requirements checklist on the spec (below) | QA | Is the spec complete, testable and consistent? |
| 5 | **Tasks** | Ticket issues (template "Ticket"): small slices with acceptance criteria ACn, each naming its spec section and its proof | none | |
| 6 | **Analyze** | Trace table spec ↔ ADR ↔ ticket ↔ test in the milestone doc; every US and D has a ticket, every AC has a test or record, nothing in a ticket is absent from the spec | none | Gaps or drift send the work back to 2 |
| 7 | **Test** | Test-only PR: tests in `locked/` folders, each shown failing by CI, then merged | QA | Does each AC have a test that a wrong implementation would fail? Exact error keys, no tests that can't fail? |
| 8 | **Implement** | Code PR: moves the locked tests unchanged to their live folders; code until they pass | none | |
| 9 | **Converge** | Compare the merged code with the spec; the milestone doc's "Converge" note lists each US and D as met, changed (spec updated) or missing | none | Anything missing becomes a new ticket and goes back to 8 |

## Rules for each step
- **Spec changes** only by editing it in place with a dated line under "Changes" naming the ADR or
  answer behind it. When an ADR changes what a spec says, the ADR wins and the spec is updated in
  the same PR that adds the ADR.
- **Requirements checklist (step 4)**, ticked on the spec issue: every story and decision is
  numbered; each is testable, with expected values or error keys named; no "fast", "secure" or "etc."
  without a number or a test; each threat maps to an ASVS L2 item and a test or check; every
  unverified item names the ticket that measures it; out of scope is explicit.
- **Acceptance criteria**: each names the spec section it comes from and the test (or recorded
  measurement) that proves it. A ticket with no testable criterion is not ready.
- **Locked tests (step 7)** live in `supabase/tests/locked/` (pgTAP), `supabase/tests/locked/race/`
  (race rows and checks), `e2e/locked/` (Playwright) and `scripts/ci/locked/<tool>/` (gate
  self-tests). CI runs them and requires **each to fail** on `main`
  (`scripts/ci/locked-must-fail.sh`), so a test that can't fail can't be locked.
- **Imports in locked specs** use the alias `@e2e/support/...` (never `./` or `../`), so moving a spec
  from `e2e/locked/` to `e2e/` changes no byte (the alias is in `tsconfig.json`).
- **Implementation (step 8)** `git mv`s each locked test to its live folder (`supabase/tests/database/`,
  `supabase/tests/race/`, `e2e/`, `scripts/ci/<tool>/`) byte for byte and may add, edit or delete no
  other test. The test lock gate (`scripts/ci/test-lock/gate.py`) fails the Lint job otherwise.

## Recording a gate
Each gate gets one comment on the spec issue (steps 1 to 4) or one section in the PR description
(step 7), in this form:

```
Gate 3 Plan (Tech lead role): self-reviewed under full autonomy, 2026-12-05.
Checked: <the gate questions answered, one line each>.
Findings fixed: <list, or "none">.   Overruled by owner: <no | what>.
```

The PR template carries the step 7 block; the issue templates carry steps 1 to 6.

## When a locked test is wrong
Stop coding. Open a test-only PR that fixes the locked test, says why in its description (the spec
section, ADR or measurement that shows it was wrong), and re-run gate 7 on it. The implementation
PR then moves the fixed test. Only when that split is impossible (a test helper and the code it
drives must change in one commit), the owner adds the label `test-change-approved` to the
implementation PR and re-runs its Lint job; the gate then lists the test changes as notes, and the
PR description lists each one and why. Claude sessions never add that label.

## What is a test, code or docs to the gate
- Tests: `supabase/tests/**`, `e2e/**`, `playwright*.config.ts`, `scripts/ci/db-race-check.sh`,
  `scripts/ci/**/test*.py`, `scripts/ci/test-*.sh`, `scripts/ci/*/test-*.sh` (live shell tests, in a
  tool's folder or deeper) and `scripts/ci/locked/**/test*.sh` (locked shell tests). Other shell scripts
  under `scripts/` are code.
- Docs: `docs/**`, `*.md`, `LICENSE`, issue and PR templates.
- Code: everything else, CI workflows and gate scripts included.

A PR that changes no code may change tests freely. Dependabot PRs change no tests, so they pass.

## Tests for behaviour that already exists
When a ticket only proves behaviour that earlier work built (for example #64, hostile file names),
its tests can't fail on `main`, so they can't be locked. They go in the live folders in a test-only
PR, marked "characterization" in the file's header comment, and gate 7 records that each passes on
`main` and that a wrong implementation would fail it (name the mutation tried). If one fails, the
ticket has found a bug: fix it in a code PR that cites the test.

## Tickets that are not code
Measurement, rollout and SiegeKit tickets (for example #65, #66, #67) have no locked tests. Their
criteria name the measurement or record that proves each one; step 7's gate then checks that each
criterion has a named record, and the record lands in the milestone doc.

## Before this rule
PR #86 (#62, deletes) was opened on 2026-12-02 with its tests committed first inside the PR. It
predates this rule; Gobbu decides whether it merges with `test-change-approved` or is split.
