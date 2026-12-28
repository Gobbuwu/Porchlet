# 0065. A mistake that could happen again becomes a check

- Status: Accepted (2026-12-28, Gobbu; audit spec #260).

## Context
The audit of 2026-12-28 (spec #260) found two mistakes that no check had caught:
- The orphan script passed its tests and failed on hosted Supabase, because the local stack gives
  `service_role` more rights than a hosted project does (#250, ADR 0063).
- 28 of the 41 nightly planted cases changed definitions that a later migration had replaced, so they
  could not fail a test (#262).

Fixing the instance, or writing the lesson in a document, leaves the next one to memory.

## Decision
When a mistake could happen again, add a lint rule, type or test that catches it, with an error
message that says how to fix the cause.

- It is for mistakes likely to come back. Every check slows down each merge, so a one-off gets its
  fix and its regression test, and no new check.
- The rule goes in `docs/constitution.md` and `CLAUDE.md`.
- First uses: a CI check that fails when a planted case no longer matches the current definition
  (#262), and local `service_role` rights that match a hosted project's (#269).
- Comments follow the same idea (Gobbu, 2026-12-28): they explain why, never what the code does, and
  one that asks people not to do something becomes a check where possible. This covers new or changed
  code only. It is guidance for writers and reviewers, since no tool can judge "why" reliably.

## Consequences
- A reviewer asks of each bug fix: could this come back, and what would catch it?
- CI grows a little; a check that stops being useful is removed by a PR that says why.
