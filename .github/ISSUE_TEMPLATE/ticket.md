---
name: Ticket
about: Step 5 of the flow (docs/process.md): one small slice of a spec with testable acceptance criteria.
title: ""
---

## Parent

Spec: #  (US: , D: )

## What to build

## Acceptance criteria
<!-- AC1 ... each: the behaviour, its spec section, and the test or record that proves it. -->
- [ ] AC1 (D?): ... → proof: `supabase/tests/locked/...` / `e2e/locked/...` / record in `docs/milestones/Mx.md`

## Steps
- [ ] 6 Analyze: every AC traces to the spec and has a proof
- [ ] 7 Test: locked tests merged in a test-only PR, each shown failing by CI; gate 7 recorded
- [ ] 8 Implement: PR moves them unchanged; test lock gate and CI green; `/code-review` findings fixed at the root
- [ ] 9 Converge: milestone doc says what was built, how verified, what is unverified; spec matches the code

## Blocked by
