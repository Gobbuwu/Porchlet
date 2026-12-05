<!-- docs/process.md (9 steps), docs/constitution.md. Pick one type; delete what doesn't apply. -->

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

## Test-only PR: gate 7 (QA role)
- [ ] Each locked file fails on `main` (CI "locked tests fail" steps)
- [ ] Each test checks behaviour a member or attacker can see; every refusal names its exact error key
- [ ] Every AC of the ticket has a test or a named record

```
Gate 7 Test (QA role): self-reviewed under full autonomy, <date>.
Checked: <one line per question above>.   Findings fixed: <list or none>.   Overruled by owner: <no | what>.
```

## Implementation PR
- [ ] Locked tests moved byte for byte; no other test added, edited or deleted (test lock gate)
- [ ] `/code-review` run on the diff and findings fixed at the root
- [ ] Step 9 Converge: milestone doc updated (what was built, how verified, what is unverified); spec matches the code
- [ ] Screenshots of UI changes

Signed-off-by lines on every commit (DCO).
