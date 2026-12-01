# 0041. One module runs every signed-in workspace write

- Status: Accepted (2026-12-01, issue #69, spec #48). Builds on [ADR 0037](0037-form-answer-module.md). Changes no access decision: [ADR 0004](0004-rls-is-the-only-gate.md) and [ADR 0006](0006-inserts-through-security-definer-rpcs.md) stand, and RLS and the security-definer functions still decide every write.

## Context

The architecture review of 2026-11-30 (candidate 2, ticket #69 under spec #48) found that the eight workspace actions in `src/app/w/actions.ts` and accepting an invitation in `src/app/invite/actions.ts` each repeated the same order themselves: ID guard, signed-in check, field checks, one database call, then the answer.
- The signed-in check (`signedIn()`) was private to one file and copied by hand in the other.
- Two error mappings overlapped: `dbErrorCode()` in the workspace actions (42501 only) and `inviteErrorCode()` in `src/lib/invites.ts` (42501 plus the invitation keys). Nothing checked that every key a migration raises had a message (an unverified gap from the review).

M3's upload, delete and approval actions (#60 to #63) would add four more copies.

## Decision

1. `src/lib/workspace-action.ts` runs every workspace action (GLOSSARY.md "Workspace action"): `runWorkspaceAction(formData, action)` does, in order:
   1. the ID guard on the fields the action names, each with its format check. A malformed one answers the workspaces list with "not allowed", at the top with no form key, as before. Accepting an invitation names the token as its ID and answers `/invite` with "invite-invalid", as before;
   2. the signed-in check, else a redirect to log in with `next` set to the page;
   3. the action's field checks (`input`, which returns values or `refuse(code)`);
   4. its one call, as the signed-in user with the publishable key;
   5. the answer through the form answer module: a database error through the one mapping; for a call that returns rows, no array of rows back (`null` included) as "not allowed" unless the action gives `noRows` (withdrawing an invitation keeps "already accepted"); for an RPC that returns a value, nothing back as the general error; else the action's `done`, which runs the steps after the call and returns the success notice (or a refusal). Each action states what its call returns (`returns: "rows" | "value" | "nothing"`), so `null` (postgrest-js's answer to a 2xx with an empty body) is never read as a success for a call that should return something.
2. Each action supplies only its page, form key, field checks, call and success notice. Steps after the call stay in the action's `done`: today the invite email and the new-link cookie; in M3, storing a file's bytes and removing the row when that fails. So the module never imports the secret key, and ADR 0005's callers and `scripts/ci/check-secret-key-use.sh` don't change.
3. `src/lib/db-errors.ts` holds the one mapping, `DB_ERROR_KEYS` and `dbErrorCode()`: 42501 is always "not allowed"; a P0001 whose message is a key gets that key's message; anything else is undefined, which the module logs by SQLSTATE only and answers with the general message. The confirm-email-link flow reuses it for its invitation accept. The auth error mapping (`authErrorCode()`) stays separate. M3's new keys (`file_too_large`, `quota_exceeded`, `project_archived`, ...) are added here when their tickets land.
4. `e2e/db-error-keys.spec.ts` (no browser) reads every `raise` in `supabase/migrations` and checks both ways: every raised key maps, under the SQLSTATE it is raised with, to the entry's message; every entry is raised somewhere and is a `MESSAGES` code. A raise it can't read, or whose text is neither a key nor a listed internal check (the two "needs read committed" assertions), fails it. An `errcode` that isn't a 5-character SQLSTATE fails it. It cross-checks that the statements it read equal the `raise` words in the raw files, counted apart from its comment stripper.
5. Auth actions stay out: their order differs (a login gives its rate-limit slot back when it succeeds; sessions get flagged).

No options were measured: this is a refactor with one design, decided in the review.

## Consequences

- The workspace actions' unexpected-error log lines keep their names (`workspace create failed: code=...`, `invite accept failed: code=...`).
- The workspace actions now map the invitation keys too. Only `create_invitation` and `accept_invitation` raise them, so only the invite and accept actions can see them, as before; the table writes and `create_workspace` raise only 42501.
- A new workspace action passes a `WorkspaceAction` to `runWorkspaceAction()`; a new database key adds a line to `DB_ERROR_KEYS`, or the spec fails.
