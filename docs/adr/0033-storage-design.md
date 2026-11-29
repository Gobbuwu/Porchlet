# 0033. File storage: signed upload links, upload slots, registered-only reads, bucket in a migration

- Status: Accepted (2026-11-29, Gobbu approved the M3 plan at 06:21 UTC: D1 option A, D3 and D4 as recommended). Built in M3 PR 1 (`supabase/migrations/20261129000000_files.sql`). Extends [ADR 0004](0004-rls-is-the-only-gate.md) and [ADR 0006](0006-inserts-through-security-definer-rpcs.md) to Storage; keeps [ADR 0014](0014-server-side-auth.md). File types are [ADR 0034](0034-accepted-file-types.md).

## Context

The design (section 4) has the browser upload with the user's JWT, then call `register_file()`, and the wizard create the bucket. Two things changed that: ADR 0014 keeps the session in an `HttpOnly` cookie, so the browser can't call Storage as the user, and the M3 plan's measurements (M3.md section 2, S1 to S14) showed that a signed upload token isn't checked against RLS again when the file arrives (S6). A member can also skip Porchlet's server and call Storage directly with the public key and their own login, so every rule has to sit in a policy or a `security definer` function.

PR 1 measured the built policies through the real Storage API on the local stack (2026-11-29, Supabase CLI 3.2.0, `supabase/storage-api:v1.96.0`, `supabase/gotrue:v2.198.0`, `supabase/postgres:17.12.0.000`, `@supabase/supabase-js` 2.119.0, Node 22.23.5, Docker 29.9.3, cgroup v1, Linux 6.18 amd64 cloud container). Script and output: project files `porchlet-m3/pr1-measure/storage-flow.mjs` and `run1.txt` (not in the repo). Results, numbered as in `run1.txt`:

| # | Step | Result |
|---|---|---|
| 1a, 1b | Signed upload link for the caller's open slot, then upload with the token | Both work. The insert needs no select policy on the new row |
| 2b to 2e | Upload with the session to a path that is no slot; signed link for such a path; a client to the owner's slot; no session | All `403 new row violates row-level security policy` |
| 3a, 3b | The uploader signs or downloads their own upload before it is registered | `404 Object not found` |
| 4d, 4f | After `register_file`: owner and client sign it; outsider, another workspace's owner and no session; outsider lists the folder | Members get a link (`200`, `Content-Disposition: attachment`); the others `404`; the outsider's list is empty |
| 5a, 5b | Upsert onto a registered file; owner moves a file | `403`; `404` (no update policy) |
| 7a to 7d | Client makes a link, is removed from the workspace, then uploads with the old token | Upload **accepted** (S6 again). `register_file` gives `not_allowed`; neither the owner nor the removed client can sign it; the removed client can't sign their older registered upload either |
| 8a, 8b | Client removes the owner's deliverable, or deletes its row | 0 removed, 0 deleted |
| 8c, 8c2 | Owner deletes a row while its object exists; owner deletes a project that has files | 0 deleted; `23503` foreign key |
| 8d to 8g | Owner removes the object, then deletes the row; client does the same for their own upload | 1 and 1 each; the object's entry on the storage disk is gone |
| 8h, 8i | Client or owner removes an object that was never registered | 0 removed |
| 9a to 9d | `delete from storage.objects` as `postgres` with `storage.allow_delete_query` | The row goes, but the file stays on the storage disk (2 entries before and after) |

The first draft followed the plan's D3.4 order (row first, then object). Measurement showed Storage reads an object through the select policy before it removes it: with the row gone, `remove()` returned 0 and the object stayed (first run, same script). So the order is reversed, and the database enforces it (decision 4).

## Decision

1. **Uploads use signed upload links** (M3.md D1 A). A Server Action calls `start_upload`, then makes the link with the user's session, so RLS applies when the link is made. The page's script sends the file straight to Storage. CSP `connect-src` gains the Supabase origin in PR 2 (ADR 0013).
2. **Upload slots** (`private.upload_slots`). `start_upload(project_id, file_name, size_bytes)` checks that the caller is a member of the project's workspace and the project is active, the name (1 to 200 characters, no control characters), the size against the bucket's limit, a cap of 30 slots per user per hour (closed ones count), and that the workspace's registered files plus its open slots' declared sizes plus this one fit its quota. It returns a server-chosen path `<workspace>/<project>/<uuid>`; the uuid becomes the file id. A slot is open for 2 hours, the token's lifetime (S5). The storage insert policy accepts only a path of one of the caller's open slots in a workspace they still belong to. `size_bytes` is an addition to the plan's signature: without it the quota check at the start couldn't reserve anything.
3. **Reads need a registered file.** The storage select policy accepts an object only if a `files` row with its path is in one of the caller's workspaces. `register_file(object_path)` takes the size from `storage.objects.metadata`, requires the object's `owner_id` to be the caller, sets `kind` from the caller's role and closes the slot. It locks the slot row, then the workspace row, so two registrations at the quota edge count one after the other (race check 7). It and `start_upload` refuse any isolation level other than read committed, as `create_invitation` does.
4. **Deletes remove the object first, then the row.** The storage delete policy and the `files` delete policy accept the same people: the uploader while still a member, and the workspace's owners. The `files` policy also requires that the object is already gone, so no delete order can leave an object that nobody can read or remove. The plan's `delete_file` RPC isn't needed: a plain delete policy does the job, so there is one function less. The `files` foreign key to `projects` is `on delete restrict`, because a cascade would delete rows and leave their objects unremovable.
5. **The bucket is created in a migration** (M3.md D4), with `on conflict do nothing`, followed by a check that stops the migration if a bucket of that name exists with other settings. An existing bucket is never rewritten, and a public or wider one isn't kept silently. Local, CI and the wizard's migrate step all get the same bucket, and SiegeKit's `--source` finds its name.
6. **Approvals are written only through `set_approval`.** The design granted insert and update on `approvals`; the RPC instead takes the caller's id, accepts clients of the file's workspace only and deliverables only, and keeps one row per client per file.

## Consequences

- **Orphans** (objects never registered) can't be read, signed or removed by anyone with a login (8h, 8i), and a SQL delete leaves their bytes on the storage disk (9d), so cleanup needs the Storage API with the secret key. That would widen ADR 0005, so automatic cleanup is a named gap for M5 with its own decision. Until then orphans come only from uploads that are never registered (an abandoned upload, a removed member's late upload, a leaked token), bounded by the slot cap: 30 × 10 MiB per user per hour. They count against the Supabase project's storage (1 GB on the free plan), not the workspace quota.
- A removed member, or anyone holding a leaked token, can still upload for up to 2 hours (7a, S6). The upload stays unregistered and unreadable.
- A project with files can't be deleted until its files are. Porchlet has no project delete in the UI today (`grep` of `src`: no `projects` delete); PR 2 or later must delete files (objects, then rows) first.
- Quota counts registered files plus open slots' declared sizes. A client can declare a small size and upload up to 10 MiB; `register_file` then checks the real size.
- The Storage API rules measured here are for storage-api v1.96.0 on the local stack. Hosted `porchlet-test` is checked by PR 1's rollout file, and R3 repeats the upload, read and delete checks there.
- `aal2()` on the owner's delete and on the new tables comes in M4 (M2.md D1).
