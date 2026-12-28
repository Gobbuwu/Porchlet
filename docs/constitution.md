# Constitution

The rules every step of [the 9-step flow](process.md) obeys, for people and for Claude sessions.
Where a spec, plan or ticket conflicts with this file, this file wins; change it only by an ADR.
The longer reasons are in the ADRs it links.

## Standards
- **OWASP ASVS Level 2** is the security bar ([ADR 0011](adr/0011-owasp-asvs-level-2.md)). Every
  spec maps its threats to ASVS items; every threat has a test or a recorded check.
- **NIST SSDF** practices: specs, threat models, reviews, tests, dependency review, signed and
  documented releases.
- **7-day triage** for security reports; open sign-up; MIT licence.

## Evidence and quality
- **Evidence.** Never guess. Back each key claim with a test, a measurement or a cited source;
  label the rest "unverified", and verify every unverified item before the PR that relies on it
  merges (or move it to a named, accepted gap in the milestone doc).
- **Root causes.** Fix the cause and the whole class of failure, not one instance. Never re-run a
  flaky test to make it pass. Never weaken, skip or delete a test or a CI gate to get green.
- **Repeat mistakes become checks** ([ADR 0065](adr/0065-repeat-mistakes-become-checks.md)). When a
  mistake could happen again, add a lint rule, type or test that catches it, with an error message
  that says how to fix the cause. Only for mistakes likely to come back: every check slows merging.
- **Comments explain why, never what the code does** (ADR 0065). If a comment asks people not to do
  something, replace it with a check where possible. For new or changed code; no cleanup of old comments.
- **RLS and definer functions are the only gate** ([ADR 0004](adr/0004-rls-is-the-only-gate.md),
  [0006](adr/0006-inserts-through-security-definer-rpcs.md)); writes go through RPCs.
- **Dependencies** are pinned exactly; each new one is reviewed before it is added.

## Security handling
- **Secrets** never go in the repo, commits, logs or chat. Only `NEXT_PUBLIC_*` values reach the
  browser; the Supabase secret key is server-only ([ADR 0005](adr/0005-secret-key-two-server-routes.md)).
- **Security testing** runs only against the local stack or a throwaway Supabase project, never
  real users' data.
- **Weak spots in Porchlet** are reported privately (a GitHub security advisory), never in a public
  issue, PR or commit message. **SiegeKit** is read-only from here: its bugs are issues labelled
  `from-porchlet`; never push or open PRs there.

## Source control
- **One PR per change**; CI green before merge; squash merge only. Run `/code-review` on the diff
  and fix real findings before merging.
- **No force-pushes, no direct pushes to `main`** (the ruleset enforces both).
- **DCO.** Every commit has `Signed-off-by: Dung Le <347100038+Gobbuwu@users.noreply.github.com>`
  matching its author; set the author repo-locally and use `--trailer`, never `-s`.
- **Decisions** are ADRs; each milestone's record is `docs/milestones/Mx.md`.

## Process
- **Spec first, tests locked first** ([ADR 0049](adr/0049-spec-driven-flow-tests-locked-first.md)): no
  code before its tests are merged and failing.
- **Gates are recorded.** Steps 1, 2, 3, 4 and 7 each end in a review gate whose sign-off is written
  on the spec issue or the PR (see [process.md](process.md)).
- **Budget** is $0: free tiers only; measure before assuming a host's limit.
