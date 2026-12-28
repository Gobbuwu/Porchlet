# 0066. An owner deletes a workspace, files first

- Status: Accepted (2026-12-28, audit #267; spec #260 US7, D7).

## Context

No page or function could delete a workspace, so an owner could never delete their own account either (`owns_workspace`, ADR 0052). Files are the hard part: a stored object must never lose its row (ADR 0036, invariant I4), and only the server, with the secret key, can remove an object.

## Decision

1. `public.delete_workspace(id, name)` deletes the workspace row; members, invitations and projects go by cascade. The caller must be an owner at AAL2 and give the workspace's name as a page shows it: a run of spaces, or a no-break space, counts as one space.
2. It refuses while any `files` row is left (`workspace_has_files`). The server action then deletes the files as `deleteFile` does (`start_delete`, Storage remove, `finish_delete`), 20 at a time, and calls it again. The database checks the name before the files, so a wrong name never deletes one. Stopped halfway, a second try goes on with what is left.
3. An upload less than 15 minutes old that hasn't finished stops the delete before any file goes.
4. The function takes the workspace row `for update` at once instead of through `private.member_role_locked`, whose share lock two deletes would both have to upgrade (a deadlock). `accept_invitation` now locks the workspace before the invitation, the order the cascade takes them (ADR 0044).

## Options not taken

- **Cascade the files too and leave the objects to the orphan script**: bytes the owner asked to delete would stay until an operator runs it (ASVS 8.3.2).
- **A background job that deletes later**: needs a new state and a scheduler that can reach Storage, for a delete that takes seconds.

## Consequences

- A workspace with very many files may outlast the host's time limit for one request; the owner presses the button again and it goes on.
- There is no undo and no grace period. The page asks for the name and says so.
