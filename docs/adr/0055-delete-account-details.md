# 0055. Deleting an account: null uploaders, one more lock order, and decisions that outlive their client

- Status: Accepted (2026-12-06, M4 ticket #115; self-reviewed under full autonomy). Refines ADR 0052 decisions 1 and 2, and ADR 0044 for one function.

## Context

1. ADR 0052 makes `files.uploaded_by`, `approvals.client_id`, `workspaces.created_by` and `invitations.invited_by` null once their account is deleted. `finish_upload` and `start_delete` compared `uploaded_by <> v_uid`, which is null, not true, for a null `uploaded_by`: the refusal did not fire. Any member could then delete a former member's upload, and any signed-in user could call `finish_upload` on it.
2. `approvals` had primary key `(file_id, client_id)`, which cannot hold a null `client_id`.
3. `accept_invitation` read the caller's `auth.users` row without a lock, so an accept racing `delete_account` could run into the foreign key from `workspace_members`. `clear_unconfirmed_signup` locks an invitation row and then deletes an account, so a lock on the account taken before the invitation by `accept_invitation` would deadlock with it.

## Decision

1. The checks that mean "not the uploader" use `is distinct from` (`finish_upload`, `start_delete`): a null uploader is nobody's, so only an owner can delete the upload, and nobody finishes it. Pages treat a null `uploaded_by` the same way (no Delete button for a client).
2. `approvals` gets `unique (file_id, client_id)` in place of the primary key. Nulls are distinct, so a file keeps every decision of every former client, and `set_approval`'s `on conflict (file_id, client_id)` still finds one row per live client (no call writes a null client).
3. `accept_invitation` locks the invitation row first, as before, then reads the caller's account `for key share`, and answers `not_allowed` when it is gone. The order is invitation, then account, the same as `clear_unconfirmed_signup`. `delete_account` locks the account `for update` first and only then the caller's workspaces and memberships, so an accept that waited finds no row.
4. `/settings` has no code field for a user with a verified factor: `delete_account` needs `mfa_ok()` (AAL2 for such a user), which the proxy already requires of a protected page, and the current password is the re-authentication (ASVS 3.7.1). The password is checked by a client that keeps no session (and signs out at once), under the login-failure limits of ADR 0015, given back on a right password.
5. Pages show "a former member" for a null uploader (file item "from a former member") and a null client (Decisions "a former member: Approved").

## Consequences

- The Decisions list for a file can show several "a former member" lines; they cannot be told apart.
- An accept of an invitation by a user whose account is being deleted answers `not_allowed`, not a foreign-key error.
- The deleted user's own sessions, and any session of the password check, vanish with the row; the access token of the browser stays valid until it expires but names no user (measured by `e2e/delete-account.spec.ts`).
