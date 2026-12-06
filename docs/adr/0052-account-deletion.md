# 0052. Deleting an account

- Status: Accepted (2026-12-05, M4 plan, spec #104 US10, US11, D9; self-reviewed under full autonomy).

## Context

ASVS 8.3.2 asks for a way for users to remove their data; 3.7.1 asks for re-authentication before sensitive account changes. `auth.users` is referenced without `on delete` by `files.uploaded_by`, `workspaces.created_by` and `invitations.invited_by`, and with `cascade` by `approvals.client_id`, so today a deletion either fails or silently drops a client's decisions. `private.delete_unused_invited_users` already deletes `auth.users` rows from a definer function (applied on porchlet-test), so no secret key is needed (ADR 0005).

## Options

| Option | Effect |
|---|---|
| **A. Definer `delete_account()`, references set to null (chosen)** | No secret key; uploads and decisions stay as "a former member" |
| B. `auth.admin.deleteUser` with the secret key | Widens ADR 0005 to a third use |
| C. Cascade the user's files and decisions | The owner loses evidence of approvals and deliverables they received |

## Decision

1. Migration: `files.uploaded_by`, `approvals.client_id`, `workspaces.created_by`, `invitations.invited_by` become nullable with `on delete set null`; the unique decision per client per file keeps working (nulls are distinct, and a null row is never updated again).
2. `public.delete_account() returns void` (definer, `search_path = ''`): `mfa_ok()`; refuses `owns_workspace` (P0001) if the caller owns any workspace and `is_instance_admin` (P0001) for the instance admin; locks the caller's memberships' workspaces in id order (ADR 0044); deletes `auth.users where id = auth.uid()`. Profiles, memberships and sessions go by cascade.
3. The `/settings` action checks the current password first with a separate client that keeps no session, under the login-failure limits (ADR 0015), then calls the function with the user's session, signs out locally and lands on `/` with the notice `account-deleted`.
4. Pages show "a former member" where `uploaded_by` or `client_id` is null.

## Consequences

- Owners can't delete their accounts in M4 (no workspace deletion or transfer yet; spec #104 Q3).
- An invited email stays in `invitations` after the invitee deletes their account (M6 privacy template).
- Unverified U3: the definer delete on hosted Supabase; measured in the hosted rollout ticket.
