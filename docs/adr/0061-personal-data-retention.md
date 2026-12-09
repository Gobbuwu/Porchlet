# 0061. Personal data retention: counters leave with the account, expired invitations after 30 days

- Status: Accepted (2026-12-09, M6 spec #195 US18, D20, ticket #213; DoD: none, a privacy hardening of the 0.1.0 release found by the data inventory).

## Context

The data inventory (#202) found three places where personal data outlived its purpose: `private.invitation_sends` and `private.file_uploads` keep a `user_id` with no foreign key, so `delete_account` (ADR 0052) left them behind; and expired invitations, with the invited email, stayed forever.

## Decision

1. `public.delete_account()` deletes the caller's rows in both tables, after taking the caller's account row lock (every writing function takes it first, so none adds a row for the caller meanwhile).
2. The hourly job `porchlet-delete-unused-invited-users` keeps its name and command; `private.delete_unused_invited_users()` also deletes unaccepted invitations whose `expires_at` is more than 30 days ago, only when called with no address (the job). Deleting an invitation fires the existing `invitations_after_delete` trigger, which removes an unused invited account with no open invitation left. Lock order is invitation, then account, as in `accept_invitation` (ADR 0044).
3. Accepted invitations stay: they record who joined a workspace. Their `email` stays too; this is a named gap in the data inventory, not decided here.
4. The 30-day window is fixed in the function, not a setting. The data inventory and the privacy template state it; an operator who changes it changes the template.
5. The lock lint baseline loses the entry for the old definition of `delete_unused_invited_users` (the baseline only shrinks); the read in the new definition carries a `-- nolock:` reason with the same argument.

## Options considered

A setting for the window (a table or a database setting): more to configure and to document, for a default nobody asked to change. Not measured. Deleting accepted invitations too: loses the record of how a member joined; the spec asked for expired invitations only.

## Consequences

Rows older than the window are deleted for good. A migration on a hosted database takes effect at the next hourly run; the first run after it deletes every unaccepted invitation that expired more than 30 days before.
