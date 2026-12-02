# 0035. Uploads land in a quarantine bucket; only Porchlet's server writes the files bucket

- Status: Superseded by [ADR 0036](0036-server-only-storage.md) (2026-12-02). Never built on `main`: PR #42 was closed unmerged on 2026-12-01 (spec #48); its branch `claude/project-thread-cvl6hl` is kept. Its amendment of ADR 0005 never landed; ADR 0036 amends ADR 0005 instead. Kept here as the record of what was tried. Original status: Accepted (2026-11-30, Gobbu chose "Quarantine + server copy" on the decision card at 13:02 UTC, after four review rounds of PR 1 kept finding upload-slot bugs). Built in M3 PR 1 (`supabase/migrations/20261129000000_files.sql`); the server step is PR 2. Replaces the upload link window, the 2 hours 10 minutes slot life and the wait before removal in [ADR 0033](0033-storage-design.md) (decisions 2, 4 and 8 as first written). Amends [ADR 0005](0005-secret-key-two-server-routes.md): PR 2 adds a third use of the secret key.

## Context

As first built, clients uploaded straight into `deliverables`, the bucket members read. That put Storage's handling of client writes inside Porchlet's security boundary, and each review round found another part of it to guard:

- Storage checks RLS when a signed upload link is made, not when it is used (M3.md S6), so a link outlives membership changes.
- A link's life is a Storage setting a deployment can change (`UPLOAD_SIGNED_URL_EXPIRATION_TIME`; 7200 s measured locally, S5; storage-api v1.96.0 falls back to 60 s when it is unset, read in its `dist/config.js`), and Storage dates the link on its own clock.
- A path that was freed accepts an old, still-valid link again (measured below, H7).
- Copy, move and metadata paths, and one write path that skips the type check (ADR 0034).

Each fix added a rule tied to one of these behaviors: links only in a slot's first 5 minutes, a slot life of the link's 7200 s plus margins, no removal until the slot expired, clock-drift measurements. Each rule rested on a setting or a clock Porchlet doesn't control, and the next review found the next gap. The root cause was the design, not the individual rules: the bucket people read was one clients could write.

## Options

| Option | Cost | Coverage |
|---|---|---|
| **A. Quarantine bucket plus a server copy (chosen)** | The server downloads and re-uploads each file (at most 10 MiB) with the secret key, a third use of it (ADR 0005); about one extra transfer per file | Clients never write the bucket that is read. Link life, clock drift, freed paths and the client write paths no longer decide what members can read |
| B. Keep one bucket and the round-4 rules | None now | Every rule above stays tied to Storage settings and clocks; four rounds each found a new gap |
| C. Uploads through a Porchlet route (no direct Storage writes) | Every upload passes through a function (about 4.5 MB request body on Vercel, from its docs) | Breaks 10 MiB files on Vercel |

## Measurements

Measured through the Storage API on two test buckets with the same policies (`m3r-in` as the quarantine, `m3r-out` as the files bucket), with the public key and accounts made by SQL; Porchlet's server was played by a second account that test-only policies gave the reads and writes the secret key would have (the secret key of `porchlet-test` stays out of this container). Locally the same steps were also run with the secret key itself (`measure-1.mjs`, `measure-1-run1.txt`, B1 to B9), with the same outcomes (a client's copy within the files bucket got `400` there instead of `403`: refused either way). Local: Supabase CLI 3.2.0, `supabase/storage-api:v1.96.0`, `supabase/postgres:17.12.0.000`, `@supabase/supabase-js` 2.119.0, Node 22.23.5, Docker 29.9.3, Linux 6.18 amd64 cloud container (2026-11-30 13:06 UTC). Hosted: `porchlet-test`, storage-api 1.100.0 (13:07 UTC; buckets, policies and test users removed afterwards, checked through the connector). Script and output in the project files: `porchlet-m3/redesign/hosted-measure.mjs`, `hosted-measure-local.txt`, `hosted-measure-hosted.txt`. Both runs gave the same results:

| # | Step | Result |
|---|---|---|
| H1 | Client makes an upload link for its slot in the quarantine bucket and uploads 500000 bytes | Both work |
| H2 | Client reads, removes, or upserts over its upload | `404`; 0 removed; `403` (no select, delete or update policy) |
| H3 | Server downloads it, counts the bytes, uploads them to the files bucket with a type it sets | 500000 bytes; stored with size 500000 and `application/pdf`; a secret-key upload stores `owner_id` null (`measure-1-run1.txt`, B5) |
| H4 | Client uploads to the files bucket, makes a link there, copies or moves a readable file there, removes it | `403`, `403`, `403`, `404`, 0 removed (no insert or update policy; delete needs a registered file) |
| H5, H6 | Server replaces the quarantine object with a 0-byte placeholder; the old link is used again | Placeholder stored; `409 The resource already exists` |
| H7 | Server removes the placeholder; the old link is used again | Accepted: a freed path takes an old link, so the placeholder stays |

Also measured (`measure-1.mjs`, `measure-1-run1.txt`, local): a copy with metadata `{size: 1}` can't fake the stored size (it stays 500000), so `register_file` refuses it on a 1-byte slot.

## Decision

1. **Two private buckets with the same size limit and type list** (ADR 0034), both created by the migration: `uploads` (the quarantine) and `deliverables` (the files).
2. **Policies.** `uploads`: insert only into the path of one of the caller's live slots (`uploads_insert_live_slot`); no select, update or delete for anyone with a login. `deliverables`: select of registered objects and delete by the uploader (still a member) or an owner, as before; no insert or update policy, so no client writes, copies, moves or upserts there.
3. **The server step (PR 2).** After the browser's upload, a Server Action calls `check_upload(path)` with the user's session: it confirms the path is one of the caller's live slots in an active project with the caller's own upload there, and returns the declared size. Only then, with the secret key, it downloads the upload, counts its bytes, and uploads them to the same path in `deliverables` with the type it sets (no upsert). Then `register_file` runs with the user's session. Then the server replaces the upload with a 0-byte placeholder (H5), so the slot's link gets `409` from then on. If registration fails, the server removes its copy. PR 2 builds and tests this, in `src/lib/supabase/admin.ts`, the only module that reads the key.
4. **`register_file` checks both halves.** It requires the caller's own upload in `uploads` at the path (`owner_id` = the caller) and the server's copy in `deliverables` (`owner_id` null, which only a secret-key write gives), and takes the size, type and object id from the copy. Its other checks (slot, membership, project, declared size, type list, quota) are unchanged.
5. **Slots live 2 hours and only reserve quota.** No link window, no clock margin: where a client writes and how long its link lives no longer decide what anyone can read. A registered file can be removed right away, since no client can write its path again.
6. **Placeholders stay.** A freed quarantine path accepts an old link (H7), so the server never removes a placeholder; removing placeholders and never-registered uploads is part of M5's cleanup decision (ADR 0033, Consequences).

## Consequences

- What a client can still do with Storage directly: write once to its own live slot's path in `uploads` (a second write gets `409`, an upsert `403`). Nobody with a login can read it, and nothing but the server step copies it out. A removed member, or anyone with a leaked link, can still write there until the link expires; the upload is never registered (`register_file` refuses a slot that isn't live).
- The secret key gets a third use (ADR 0005, amended): PR 2 adds the copy to `admin.ts` and updates `scripts/ci/check-secret-key-use.sh` to allow the new caller. The key bypasses RLS, so the server step acts only on a path `check_upload` confirmed with the user's session; `register_file`'s checks hold whatever the server does. A copy that then fails to register is removed by the server. If the server step stops between its copy and `register_file` (a timeout, which the next item leaves unverified for 10 MiB on Vercel) or its removal fails, the unregistered copy stays in `deliverables`: unreadable (only registered objects are served) and not counted in the quota, so orphans can reach twice the bound of ADR 0033 (Consequences). PR 2 removes the copy on every failure path it can catch; M5's cleanup decision covers both buckets.
- Each file is stored twice until the placeholder replaces the upload, then once (plus a 0-byte object). Uploads that are never registered stay in `uploads`, bounded by the caps (ADR 0033, Consequences).
- The server's transfer of up to 10 MiB per file in a Server Action on Vercel Hobby fits its limits (unverified: PR 2 measures it).
- pgTAP stands in for both writes with `storage.objects` rows (100_files); `scripts/ci/db-race-check.sh` does the same. The whole flow through the real Storage API on the built migration, with the secret key playing the server step, was measured locally (`porchlet-m3/redesign/flow-2.mjs`, `flow-2-run1.txt`, storage-api v1.96.0, 2026-11-30 13:53Z): every step as designed, listed in M3.md section 9. On hosted storage the built migration is checked by the fix-up's checks; the flow on hosted, with Porchlet's real server step, is PR 2's and R3's.
