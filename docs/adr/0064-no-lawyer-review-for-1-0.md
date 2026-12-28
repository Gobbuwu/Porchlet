# 0064. No lawyer review is required while Porchlet is free and non-commercial

- Status: Accepted (2026-12-28, by Gobbu). Replaces ADR 0060 decision 5 and the lawyer line in ADR 0003's consequences.

## Context

Definition of done item 7 asked for a lawyer's review of the legal files before 1.0, and v0.1.0 carried its absence as a named gap (ADR 0060 decision 5). That was the project's own rule. The maintainer is one person with no budget for legal services, and Porchlet is free, MIT-licensed and self-hosted: the project runs no instance and holds no user data.

## Decision

1. Neither v0.1.0 nor 1.0 needs a lawyer's review. Definition of done item 7 asks only that the files exist.
2. The legal files and the good-faith section of `SECURITY.md` keep saying that no lawyer has reviewed them, so nobody takes them for reviewed advice.
3. The decision holds while Porchlet stays free and non-commercial. Before anyone sells it, or the project hosts it for others, Gobbu decides again. `docs/legal/review-packet.md` stays in the repo for that.
4. Third-party licence terms are not waived. The licence check, its exceptions list and the notices file (ADR 0059 decision 6) stay as they are, including for the 14 LGPL-3.0-or-later sharp packages. Their notices lacked the licence text until #257.

## Consequences

The questions in the review packet stay unanswered by a lawyer, including the LGPL one. Operators remain responsible for the law that applies to their own instance; the privacy template says so. This ADR is a project decision, not legal advice.
