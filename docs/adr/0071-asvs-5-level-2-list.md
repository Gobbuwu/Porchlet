# 0071. One ASVS version, 5.0.0, with every Level 2 requirement listed

- Status: Accepted (2026-12-28, audit #270; spec #260 US10, D10). Confirms [ADR 0011](0011-owasp-asvs-level-2.md). Replaces the open point on combined spaces in [ADR 0062](0062-asvs-403-password-and-session-limits.md).

## Context

ADR 0011 chose ASVS 5.0.0. Later threat models and ADR 0062 used 4.0.3 numbers, and nothing listed the requirements that no threat model touched. So "Level 2" could be claimed, but not checked. The numbers differ between the versions, and so do some rules.

## Decision

1. **5.0.0 is the version.** New specs, tests and ADRs use its numbers. The 4.0.3 numbers in [security-mapping.md](../security-mapping.md), M4 to M6 and ADR 0062 stay as a record of what those reviews read.
2. [asvs-level-2.md](../asvs-level-2.md) lists all 253 Level 1 and Level 2 requirements as met, not applicable or a deviation. [security-design.md](../security-design.md) holds what the standard wants written down.
3. **Combined spaces in passwords are not handled.** Only 4.0.3 (2.1.1) asks for it. 5.0.0 asks that a password is checked exactly as typed (6.2.8), which Porchlet does.
4. What ADR 0062 decided stays: 12 characters (5.0.0 asks 8 and advises 15), 12 hours, 2 hours idle.

## Accepted deviations

| No. | What Porchlet does instead, and why |
|---|---|
| 5.2.2 | Checks a file's declared type, not its ending or content ([ADR 0034](0034-accepted-file-types.md)). A wrong type can't run: every download is an attachment with `nosniff` in a sandbox, and nothing on the server opens a file. |
| 5.4.3 | Doesn't scan uploads for malware. A scanner is another service to run or pay for, and sending clients' files to one would share them with a third party. Only invited members can upload, and downloads never open inside the site. The person who opens a file relies on their own computer's scanner. An operator who takes files from people they don't know should add one. |
| 6.3.3 | A second factor is needed to change a workspace as its owner. For clients it is offered, not required ([ADR 0050](0050-totp-and-aal-rules.md)): they reach one workspace and would otherwise need an authenticator app to approve one file. |
| 6.5.5 | An authenticator code is accepted for about 90 seconds, not 30: Supabase Auth takes the step before and after, for clocks that are off. Each code works once ([ADR 0053](0053-mfa-challenge-limits.md)). |
| 7.5.2 | Partly met. The settings page lists the account's sessions and asks for the current password before ending others, and the database holds it to that ([ADR 0069](0069-account-sessions.md), [ADR 0072](0072-recorded-identity-checks.md)). Supabase Auth's own sign-out calls keep Supabase's rules. |
| 13.3.1 | Keys are in the host's environment variables, not a separate vault. The app needs three values at start, and a vault would need a key of its own in the same place. |
| 14.2.1 | An emailed link carries its code in the address, as a link must. It works once, for 10 minutes (an invitation: 7 days, and only for the invited address), only on a button press, and isn't sent to other sites. The host's request log keeps the address. |
| 14.3.3 | Two cookies besides the session hold a secret: the authenticator key during set-up (10 minutes) and a new invitation link (5 minutes). Both are `HttpOnly` and `Strict`, and are cleared after use. |
| 16.4.3 | The log goes to the host, apart from the app, but nothing raises an alert or keeps a longer copy unless the operator adds a log drain ([ADR 0070](0070-security-log.md)). |

## Consequences

- A deviation that stops being true, or a new one, changes this table's successor and the list in the same PR.
- The list is a self-assessment. It is no certificate.
