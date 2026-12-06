# 0051. Sending an invitation again

- Status: Accepted (2026-12-05, M4 plan, spec #104 US8, D8; self-reviewed under full autonomy).

## Context

Invitations store only the token's sha256 (ADR 0024, `create_invitation`), so the server can't send the same link twice. A pending invitation blocks a new one for the same email (`invitation_pending`), so today an owner whose invite email was lost or expired has to withdraw and invite again.

## Options

| Option | Effect |
|---|---|
| **A. `resend_invitation` rotates the token (chosen)** | One call; old link stops working; counts against the hourly limit |
| B. Store the raw token to resend it | Breaks ADR 0024's "hash only" rule; a database read leaks live links |
| C. Withdraw and invite again in the app | Two calls, not atomic; spends the workspace's pending count twice in a race |

## Decision

`public.resend_invitation(p_invitation_id uuid) returns text` (definer, `search_path = ''`): `mfa_ok()` and owner of the invitation's workspace at AAL2 (ADR 0050), else `not_allowed` (42501) or `mfa_required`; locks the workspace row then the invitation row (ADR 0044 order); refuses an accepted invitation (`invitation_used`); applies the hourly limit (`hourly_invitation_limit`, the same `private.invitation_sends` log); sets a new `token_hash` and `created_at = now()` (so the expiry restarts); returns the raw token once. The action emails it the way `create_invitation`'s does (ADR 0024), and the race matrix gets rows for resend against accept, withdraw and member removal.

## Consequences

- An old link answers `invitation_invalid` after a resend.
- A resend costs one of the owner's hourly invitations, so it can't be used to mail-bomb.
