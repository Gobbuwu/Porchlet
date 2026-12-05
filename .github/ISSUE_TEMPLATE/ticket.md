---
name: Ticket
about: One slice of a spec, with testable acceptance criteria (docs/process.md step 2).
title: ""
---

## Parent

Spec: #  (sections: )

## What to build

## Acceptance criteria
<!-- Each: the behaviour, its spec section, and the test or record that proves it. -->
- [ ] AC1 (S?): ... → proof: `supabase/tests/locked/...` / `e2e/locked/...` / record in `docs/milestones/Mx.md`

## Process
- [ ] Locked tests merged in a test-only PR, each shown failing by CI
- [ ] Implementation PR moves them unchanged and passes the test lock gate; CI green
- [ ] `/code-review` on the diff; findings fixed at the root
- [ ] Milestone doc updated (built, verified, unverified)

## Blocked by
