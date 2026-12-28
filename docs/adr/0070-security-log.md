# 0070. A security log on the server's output, and the names a new password can't contain

- Status: Accepted (2026-12-28, audit #270; spec #260 US10, D10).

## Context

ASVS 5.0.0 Level 2 asks for a record of every sign-in attempt, every refused action and every security event, with time, person and reason (16.2.1, 16.3.1 to 16.3.3), for an inventory of what is logged where (16.1.1), and for a list of words a new password can't contain (6.1.2, 6.2.11). Porchlet logged only error codes from Supabase, without saying who or what.

## Decision

1. `src/lib/security-log.ts` writes one line of JSON per event to the server's output. Every line has `time` (UTC), `type` (`security`), `event` and `outcome`; most have `reason` (the code of the message shown; a sign-up for an address that already has an account is logged as `account-exists`, which the page hides) and `user` (the account's id). A sign-in, sign-up or reset request also has `account`: the hash of the address that the rate limits already use, so an operator can tell attempts on one account from attempts on many.
2. Events, outcomes and reasons are types. A line can't hold an address, password, code, token, file name or comment, because there is no field that takes free text.
3. The line goes where the host keeps the app's output. Porchlet sends logs nowhere itself. The inventory, how long each host keeps them and how to keep them longer are in [operations.md](../operations.md#logs).
4. A new password can't contain "porchlet" or the part of the account's email address before the @, when that part has 4 characters or more. The check at sign-in (ADR 0021) leaves these out, so nobody has to change a password they already have.

## Options not taken

- **A log table in the database**: a second store to protect, prune and export, for the same reader (the operator).
- **The visitor's IP address in each line**: the host's request log has it, and it is personal data with a longer trail than the 1 day the rate limits keep.
- **Supabase Auth's audit log alone**: it sees sign-ins, but not refused workspace actions, reached limits or the setup wizard, and it records the app server's address, not the visitor's.

## Consequences

- On Vercel Hobby the log lasts one hour. An operator who wants more needs a log drain or a plan that keeps it longer; that is their choice and cost.
- The hash in `account` stands for a person, so the data inventory lists it.
