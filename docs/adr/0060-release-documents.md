# 0060. Release documents: guide, settings, SECURITY.md, legal files, and the lost design doc

- Status: Accepted (2026-12-09, M6 spec #195 D6 to D8, D10 to D12; self-reviewed under full autonomy).

## Context

Definition of done item 7 lists ADRs, milestone docs, a settings doc, SECURITY.md, legal files and a privacy policy template, reviewed by a lawyer; item 4 needs a setup guide that works when followed alone. Items 1 and 3 refer to "the design" and "the design's security mapping": the design doc `siegekit-testbed/client-portal-design.md` was a project file, is gone from the project files (noted 2026-12-05), was never in the repo, and is not under `D:\ClaudeEnv` on Gobbu's PC (searched 2026-12-09).

## Decision

1. **SECURITY.md** at the root: GitHub private vulnerability reporting (enabled, measured 2026-12-09); acknowledgement and triage within 7 days (constitution); fixes for the latest 0.x release; coordinated disclosure, 90 days by default; scope this repo; a good-faith research statement, which the lawyer reviews.
2. **`docs/setup.md`** is the only setup guide; `docs/operations.md` keeps running tasks and links to it. It is tested only by being followed (R6).
3. **`docs/settings.md`** lists every env var the app reads and every Supabase setting it needs; `scripts/ci/settings-doc/check.py` fails CI when an env var read by `src/` is missing from it or from `.env.example`.
4. **Legal files** in `docs/legal/`: a privacy policy template for operators, a data inventory built from the migrations, and a review packet for the lawyer. `LICENSE` stays MIT. No terms-of-service template (operators' own contracts).
5. **Lawyer**: Claude prepares the packet; Gobbu picks and contacts the lawyer (legal, outside message). v0.1.0 waits for the review.
6. **Lost design doc**: its two lists are rebuilt from the repo's records. `docs/requirements.md` holds the functional requirements (every user story of the M0 to M5 specs, kept or dropped with a reason); `docs/security-mapping.md` holds every threat of the M1 to M5 threat models with its ASVS item, check and latest result. When they exist (#203), definition of done items 1 and 3 point at them instead of "the design".
7. **`scripts/release/check-docs.sh`** fails a release when any file above is missing, or SECURITY.md lacks the private-reporting link or the 7-day line, or the privacy template lacks the invited-email statement.

## Consequences

Items 1 and 3 are checked against lists built from what was specified and built, not against the original design; anything the design asked that no spec carried is not in them. If Gobbu finds a copy of the design doc, #203 compares the two and adds what is missing.
