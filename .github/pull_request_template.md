<!-- docs/process.md. Pick one type and delete the other section. -->

Ticket: #
Spec: # (sections: )

## Type
- [ ] Test-only: adds or fixes locked tests under `locked/` folders (no code)
- [ ] Implementation: code, plus locked tests moved unchanged to their live folders (`git mv`)
- [ ] Docs / spec / dependency only

## Acceptance criteria → proof
<!-- One row per criterion of the ticket. Proof: test file and name, or the measurement/record. -->
| Criterion | Spec section | Proof |
|---|---|---|
|  |  |  |

## Test-only PR
- [ ] Each locked file fails on `main` (CI "locked tests fail" step)
- [ ] Each test checks behaviour a member or attacker can see; every refusal names its exact error key

## Implementation PR
- [ ] Locked tests moved byte for byte; no other test added, edited or deleted (test lock gate)
- [ ] `/code-review` run on the diff and findings fixed at the root
- [ ] Milestone doc updated: what was built, how verified, what is unverified
- [ ] Screenshots of UI changes

Signed-off-by lines on every commit (DCO).
