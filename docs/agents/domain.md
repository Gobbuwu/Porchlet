# Domain Docs

How the engineering skills should consume this repo's domain documentation when exploring the codebase.

## Before exploring, read these

- **`GLOSSARY.md`** at the repo root.
- **`docs/adr/`**: read ADRs that touch the area you're about to work in.

If any of these files don't exist, **proceed silently**. Don't flag their absence; don't suggest creating them upfront. The `/domain-modeling` skill (reached via `/grill-with-docs` and `/improve-codebase-architecture`) creates them lazily when terms or decisions actually get resolved.

## File structure

This is a single-context repo:

```
/
├── GLOSSARY.md
├── docs/adr/
│   ├── 0001-supabase-over-firebase.md
│   └── 0004-rls-is-the-only-gate.md
└── src/
```

## Use the glossary's vocabulary

When your output names a domain concept (in an issue title, a refactor proposal, a hypothesis, a test name), use the term as defined in `GLOSSARY.md`. Don't drift to synonyms the glossary explicitly avoids.

If the concept you need isn't in the glossary yet, that's a signal: either you're inventing language the project doesn't use (reconsider) or there's a real gap (note it for `/domain-modeling`).

## Flag ADR conflicts

If your output contradicts an existing ADR, surface it explicitly rather than silently overriding:

> _Contradicts ADR 0004 (RLS is the only gate), but worth reopening because…_

## Writing an ADR in this repo

This repo's format overrides the one in `/domain-modeling`'s ADR-FORMAT.md:

- Follow `docs/adr/README.md`: one file `NNNN-short-title.md` with Status, Context, Options (with measurements where there was a real choice), Decision and Consequences. A changed decision gets a new ADR that supersedes the old one; old ADRs are not rewritten.
- Add a row to the table in `docs/adr/README.md`.
- Update the current milestone's `docs/milestones/Mx.md` (CLAUDE.md, **Decisions**).
- Pick the number after the highest one in `docs/adr/` **and** in open PRs (`gh pr list --state open`), because in-flight PRs reserve numbers before they merge.
