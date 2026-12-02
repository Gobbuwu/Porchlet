# 0036. Server-only storage: Porchlet's server is the only thing that touches Storage; files up to 4 MiB

- Status: Accepted (2026-12-01, Gobbu's answers Q1 to Q3 in the M3 re-plan, 01:35 to 01:37 UTC; written down by spec #48 and recorded here by issue #58, 2026-12-02). Supersedes [ADR 0033](0033-storage-design.md) and [ADR 0035](0035-upload-quarantine-bucket.md), neither built on `main`. Keeps the type list of [ADR 0034](0034-accepted-file-types.md). Amends [ADR 0005](0005-secret-key-two-server-routes.md) (three more uses of the secret key). Extends [ADR 0004](0004-rls-is-the-only-gate.md) and [ADR 0006](0006-inserts-through-security-definer-rpcs.md): RLS and definer functions on the `files` tables decide everything; Storage is not reachable by any member. Built by the storage slices #60 to #64.

## Context

M3 lets an owner deliver files to a client and a client send files back (M3.md section 1). ADR 0014 keeps the session in an `HttpOnly` cookie, so the browser can't call Storage as the user.

PR #42 (ADRs 0033 and 0035) let the browser upload straight to Supabase Storage with signed upload links, to allow 10 MB files on Vercel Hobby. Two measured Storage behaviours shaped everything after that (M3.md section 2, local storage-api v1.96.0): a signed upload token isn't checked against RLS again when the file arrives, for its 2 hours (S6), and a signed download link's `download` parameter isn't covered by the signature, so a link holder can open the file inline (S10). To hold the rules anyway, PR #42 grew upload slots, a link window, slot lifetimes, a quarantine bucket, a server copy and placeholders. Its record (PR #42's `docs/milestones/M3.md` section 9, "Reviews", at `ef46544`) lists six `/review-critical` rounds by Gobbu, a review by hand on Gobbu's PC, and at least six `/code-review` rounds; most real findings came from Storage behaviour Porchlet doesn't control:

- one slot gave more than one object (`/review-critical` of `79647af`, measured with `slot-invariant.mjs`);
- the slot's life rested on Storage's link lifetime, a deployment setting (`UPLOAD_SIGNED_URL_EXPIRATION_TIME`; `/review-critical` of `317f877`);
- a Storage REST copy stored a type the bucket refuses (`type-gap.mjs`, ADR 0034).

Gobbu then asked to "trace all the way back to where it all started, and stop patching" (PR #42 M3.md, `/review-critical` of `317f877`), and the re-plan (spec #48) traced the root to the browser writing Storage at all.

The hosts' request limits decide the file size if bytes pass through Porchlet's server:

- Vercel: "Vercel Functions accept request bodies up to 4.5 MB by default"; 20 MiB is "Public Beta" and needs "Performance (4 GB)" memory, "available on Pro and Enterprise plans"; "The response body size limit is 4.5 MB, except for streamed responses" (https://vercel.com/docs/functions/limitations, page `last_updated: 2026-08-24`, re-read 2026-12-02).
- Netlify: "Buffered request/response payload | 6 MB", "effectively reducing the binary request payload size limit to 4.5 MB" (https://docs.netlify.com/build/functions/configuration/, read 2026-11-29, M3.md section 2).
- Next.js 16.4.6: "Action requests are capped at 1MB by default. Configure `serverActions.bodySizeLimit` when accepting larger payloads" (`node_modules/next/dist/docs/01-app/02-guides/server-actions.md:83`). With a proxy, Next buffers request bodies up to `proxyClientMaxBodySize`, "By default, the maximum body size is **10MB**" (`.../05-config/01-next-config-js/proxyClientMaxBodySize.md`), which is above both hosts' limits, so it needs no change.

Porchlet's hosting budget is $0 (project memory), so the Pro-only 20 MiB beta is out.

## Options

| Option | Cost | Coverage |
|---|---|---|
| **A. Server-only storage, 4 MiB per file (chosen)** | Files capped near 4 MB on both hosts. Every byte passes through a function (time and bandwidth on free plans **unverified**, #65 measures). Three more secret-key uses (ADR 0005) | No member can reach Storage at all, so S6, S10, link lifetimes and copy paths stop mattering. One gate: RLS and definer functions on `files`, called with the member's own session. Works without JavaScript (ADR 0018) |
| B. PR #42: signed upload links into a quarantine bucket, server copy, signed downloads | Built, then six `/review-critical` rounds; most rounds found a gap in a rule resting on Storage behaviour (Context) | 10 MB files. Rules hold only while Storage's link life, clocks and API paths stay as measured |
| C. As A, but 20 MiB bodies on Vercel | Vercel Pro (Context) | Breaks the $0 budget; Netlify stays at 4.5 MB anyway |
| D. Give the browser the user's access token for direct uploads | Breaks ADR 0014 (ASVS 3.3.4 `HttpOnly`) | Rejected |

Measured: B (PR #42, its record above). A's limits are from the hosts' and Next's docs, not measured; #65 measures them on the Vercel preview and Netlify before M3 closes.

## Decision

1. **One private bucket, no Storage policies.** `deliverables` is created in a migration (`insert ... on conflict do nothing`, then a check that stops the migration if a bucket of that name exists with other settings; the insert carries `-- data-change: ADR 0036`, ADR 0047). `public = false`, `file_size_limit` = the cap, `allowed_mime_types` = ADR 0034's list (#61). `storage.objects` has no policy for `anon` or `authenticated`, so no login can list, read, write, copy, move or sign anything; pgTAP pins that.
2. **Upload: row first, then the object.** The form posts the file to a Server Action (multipart, no JavaScript needed; `serverActions.bodySizeLimit` set just above the cap). The action takes the size from the bytes it received, never from a form field, and calls `add_file(project_id, file_name, size_bytes, content_type)` with the member's session. `add_file` (security definer, `search_path = ''`) takes the workspace row lock, reads membership and the project's status under share locks (ADR 0044), applies the text rule to the name (ADR 0039), and in #61 the type list, the cap, the 200 MB workspace quota and 30 uploads an hour per member (a private log that survives deletes, as `private.invitation_sends`). It sets `kind` from the role and `uploaded_by` from `auth.uid()`, inserts the row and returns its id and path. The server then stores those bytes at that path with the secret key, without upsert. If storing fails, the server deletes the row through `delete_file` with the member's session.
3. **Paths come only from rows.** The path is `<workspace id>/<project id>/<file id>`, built by one server function from a row's ids; pgTAP pins that `add_file` returns the same string. The server never takes a path, bucket or file id from the request without first reading that file's row with the member's session in the same request.
4. **Download.** A route handler (GET, by file id) reads the row with the member's session; if RLS hides it, the answer is 404, the same as for an id that doesn't exist. Then the server fetches the object with the secret key and streams it with `Content-Disposition: attachment` (the stored name as RFC 6266 `filename*`, plus an ASCII fallback), the type `add_file` accepted, `X-Content-Type-Options: nosniff`, `Content-Security-Policy: sandbox` and `Cache-Control: no-store`. A row whose object is missing answers a "file missing" page. Names can't break the header: the text rule refuses controls, line and paragraph separators and bidi controls (ADR 0039).
5. **Delete (#62).** No delete policy on `files`. The server calls `can_delete_file(id)` with the member's session (the uploader while still a member, or an owner of the workspace), removes the object with the secret key, then calls `delete_file(id)` with the member's session, which checks the same rule again and refuses while the object exists (it reads `storage.objects` as a definer). So a direct `delete_file` call can't leave an object without its row. Archiving a project doesn't delete or freeze its files: reads and deletes stay as for active projects; uploads and approvals are refused (spec #48, story 19).
6. **Post-store check (found by this review, F1 below).** After storing, the server reads the row again with the member's session. If the row is gone, it removes the object it just stored. If the read fails, it logs and leaves the object (the row is most likely there).
7. **The secret key's three new uses** (ADR 0005): store, fetch and remove file bytes, each only at the path of a row that the member's own session returned in the same request (decision 3), all in `src/lib/supabase/admin.ts`, and `scripts/ci/check-secret-key-use.sh` allows exactly the upload, download and delete callers.
8. **Unchanged from the approved plan** (M3.md section 2, spec #48): approvals only through `set_approval` (clients of the workspace, deliverables only, active projects only, one current decision per client per file); `files` and `approvals` readable by workspace members through set-based helpers (check 1, F8); no insert, update or delete grants for API roles (ADR 0006); composite foreign key `files(project_id, workspace_id)` to `projects` with `on delete restrict`; coded error keys mapped to short messages; 2FA on file actions in M4. No CSP change: the browser never talks to Storage.

### The file's states (root-fix rule: model the area before coding)

| State | How it arises | What people see | Quota |
|---|---|---|---|
| Row, object stored | Upload completed | Listed; downloads | Counted |
| Row, no object yet | Between `add_file` and the store (up to the function's run) | Listed as "file missing" | Counted |
| Row, no object | Store failed and the row delete failed too; a member called `add_file` directly (no bytes); object removed, then `delete_file` failed; F1's check removed it | Listed as "file missing"; deletable | Counted (`size_bytes` as declared) |
| Object, no row | Only F1's race followed by the server dying between store and post-store check | Nothing: no policy reads it, no route serves it | Not counted |

Invariants: **I1** only the server reads or writes Storage (no policies; the key only in `admin.ts`). **I2** the server touches only a path built from a row the member's session returned in the same request. **I3** every download is preceded by a row read under the member's session. **I4** no object without its row, except the last state, which is unreadable, at a path never reused (a fresh uuid), and outside every quota. **I5** quota and the rate limit are decided in `add_file` under the workspace lock, from rows and the log, never from Storage.

### Review of the design (issue #58)

Swept with `/code-review` rigour and `review-critical-checklist.md` against spec #48 and the code it touches (`src/proxy.ts`, `next.config.ts`, `scripts/ci/check-secret-key-use.sh`, ADR 0005). Findings, each fixed in this record:

- **F1, race between upload and delete.** Spec #48 said an object never exists without its row. But an owner can delete a row whose upload is still storing: `can_delete_file` passes, removing the object removes nothing yet, `delete_file` sees no object and deletes the row, then the store lands, leaving an object with no row. Fixed by decision 6, which removes it on the next step; the only hole left is the server dying between the two, the last state above. Considered and not chosen: a lease (`delete_file` refuses rows younger than the function's maximum run), which rests on a host setting, as PR #42's slot life rested on a Storage setting; a trigger on `storage.objects`, a Supabase-owned table, run on every Storage write; storing with an RLS-bound role, which needs storage policies again.
- **F2, a third secret-key use.** Spec #48 and #58 named two new uses (store and fetch), but deletes remove the object with the key too. ADR 0005 now names all three.
- **F3, ADR 0005 said the key is "never used to read user data".** Fetching file bytes is reading user data. ADR 0005 now allows it only after the member's session read the row (decision 7).
- **F4, where paths come from.** The spec had `add_file` return the path and the download build it. Decision 3 makes one function build every path from row ids, pinned to `add_file`'s by pgTAP.
- **F5, archived projects.** Story 19 says archived files are "kept"; the delete rule had no archived condition. Clarified in decision 5: kept means archiving deletes nothing; deletes stay allowed.
- **F6, two CSP headers.** `src/proxy.ts:110` sets a nonce CSP on every response it matches. Whether the download route's `sandbox` CSP is sent beside it, merged or replaced is **unverified**; #64 asserts the exact headers on three browsers.

Checklist categories with nothing to report: no SQL built from input (the spec's RPCs take parameters); every check-then-write is under the workspace lock with share-locked reads (ADR 0044's lint and race matrix apply); no gate weakened (docs only); no existing rows rewritten (the bucket insert is new and marked, ADR 0047).

## Consequences

- Files are capped at 4 MiB (4,194,304 bytes; #61) until #65 measures the largest upload that passes on the Vercel preview and on Netlify, and changes the cap if needed. That multipart overhead keeps a 4 MiB file under 4.5 MB is **unverified**.
- Function time and bandwidth for 4 MiB uploads and downloads on Vercel Hobby and Netlify free, and that a streamed download isn't cut at 4.5 MB (Vercel says streamed responses are exempt; Netlify not read), are **unverified**; #65 measures them.
- An object with no row (F1 plus a crash) is never readable and counts only toward the instance's Storage space. Cleanup needs the secret key on paths no row names, which ADR 0005 doesn't allow; it is a named gap for M5 with its own decision.
- A "file missing" row counts its declared size toward the quota until deleted. A member who calls `add_file` directly can make such rows, bounded by the hourly rate limit and the quota.
- SiegeKit R3 (#66) sees a private bucket with no policies (`storage-write` should be refused) and a download route (`access-control` should get 404 for outsiders).
- ADR 0013 is not changed (the old plan's `connect-src` addition is dropped).
