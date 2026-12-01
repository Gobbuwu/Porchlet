# 0040. A security fix may take a release younger than 7 days, after a full diff review

- Status: Accepted (2026-12-01)

## Context

M0 set the rule "take a release only once it is at least 7 days old" (`.npmrc` `min-release-age=7`, Dependabot `cooldown`), so a just-published compromised release is less likely to land. Dependabot security updates already skip that cooldown (`.github/dependabot.yml`, line 1), but the rule had no written exception for a security fix made by hand.

On 2026-12-01 OSV published [GHSA-ghv9-86vm-4v8m](https://osv.dev/vulnerability/GHSA-ghv9-86vm-4v8m) (CVE-2026-137199, CVSS 4.0 9.2, CWE-78) for `cross-spawn`: command injection on Windows when a batch file (`.bat`, `.cmd`) is spawned with untrusted arguments. Porchlet had 7.0.6 (dev only, through `eslint@10.15.0`, range `^7.0.6`). The required **Dependency scan** check failed on every PR from then on (PR #72, run 46567735434: "VULN cross-spawn@7.0.6: GHSA-ghv9-86vm-4v8m"); `npm audit` in the same run still said "found 0 vulnerabilities".

The advisory says "This is fixed in `7.1.0` and `6.0.7`." Every fixed 7.x release is younger than 7 days: 7.1.0 (2026-11-28 18:48 UTC), 7.1.1 (2026-11-28 23:09), 7.1.2 (2026-11-29 03:57), per `npm view cross-spawn time`.

## Options

| Option | Cost | Coverage |
|---|---|---|
| A. Take 7.1.2 now, after reviewing its full diff | The 7-day wait is skipped for one package; the review replaces it | Fixes the advisory and the two later bypasses (below); the scan passes |
| B. Wait until 7.1.2 is 7 days old (2026-12-06 03:57 UTC) | Every PR is blocked for 5 days, or the scan gate is weakened with an ignore rule | Keeps the age rule; leaves the hole open on Windows dev machines meanwhile |

## Decision

A. A security fix may take a release younger than 7 days when it fixes a published advisory affecting a package in the lockfile, and the new release passes a full review first: the whole published tarball diffed against the version in use, its publisher, its dependencies and install scripts, and its registry signature. The PR records the review. Dependabot security updates already skip the cooldown; this exception adds the required review, which Dependabot's does not have, so a Dependabot security PR inside the 7 days gets the same review before it merges.

For `cross-spawn` the newest release, 7.1.2, is taken (not 7.1.0): 7.1.1 also fixes a bypass through quoted or tab-padded batch file names and an unquoted command, and 7.1.2 changes only how a found batch file is named. The review is in `docs/milestones/M3.md`, section "Dependency security fix: cross-spawn 7.0.6 → 7.1.2".

## Consequences

- `npm ci` installs a locked release younger than 7 days even with `min-release-age=7` (measured: npm 11.21.3 and npm 10.9.9 both install `cross-spawn@7.1.2` from the lockfile), and npm 11.21.3's `npm install` keeps it and rewrites nothing else in the lockfile, so this exception needs no change to `.npmrc`. Asking npm 11.21.3 for it by name (`npm install cross-spawn@7.1.2`) is refused (`ETARGET` "No matching version found for cross-spawn@7.1.2 with a date before 11/24/2026"), and a fresh resolve of `^7` picks 7.0.6, so the lockfile entry is edited by hand (version, `resolved`, `integrity`; its dependencies are unchanged) and checked with `npm ci`.
- Until 7.1.2 is 7 days old (2026-12-06 03:57 UTC), anything that re-resolves `cross-spawn` with npm 11.10 or later (a regenerated lockfile, an ESLint bump that re-resolves its dependencies) can put 7.0.6 back. The required **Dependency scan** fails on that PR, so it cannot merge silently; the fix is to keep the 7.1.2 entry.
- Any other security fix inside the 7 days follows the same review and is recorded in its milestone file.
