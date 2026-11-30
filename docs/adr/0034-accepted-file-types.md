# 0034. Accepted file types: a bucket allowlist without SVG, HTML, XHTML or XML

- Status: Accepted (2026-11-29, Gobbu chose M3.md D2 option A at 06:21 UTC). Built in M3 PR 1 (`supabase/migrations/20261129000000_files.sql`). Storage design: [ADR 0033](0033-storage-design.md).

## Context

Downloads use 60-second signed links with `download = file_name`, which makes Storage send `Content-Disposition: attachment` (M3.md S9). The M3 plan measured on the local stack (storage-api v1.96.0, Chromium 158) that the `download` parameter isn't covered by the link's signature, so whoever holds a link can drop it and open the file inline (S10). Storage serves a file as the type it was declared with, except `text/html`, which it serves as `text/plain` (S11). A script in a file declared `image/svg+xml`, `application/xhtml+xml`, `application/xml` or `text/xml` ran inline; HTML, plain text and SVG bytes declared as PDF didn't (S14). On hosted Supabase the storage origin is `<ref>.supabase.co`, a different site from the app, but a script there still runs on that origin.

## Options

| Option | Cost | Coverage |
|---|---|---|
| **A. Allowlist without the script-capable types (chosen)** | People zip an SVG, HTML or XML file to send it. The list is a setting to document | No file of another type can be registered, so none can be read, whatever path wrote it (S12 and PR 1, below). Holds whatever Firefox, WebKit or hosted storage do with those types, since none get in |
| A2. As A, plus `text/html` | Relies on Storage rewriting HTML to `text/plain`, which Porchlet doesn't control | Not measured on hosted, Firefox or WebKit |
| B. Any type, forced download only | None | A link holder opens SVG or XHTML inline (S10, S11) |
| C. Any type, downloads proxied with `nosniff` and a sandbox CSP | Every download passes through a function (about 4.5 MB on Vercel, from its docs) | Breaks 10 MB files on Vercel |

Measured: A, A2 and B in Chromium on the local stack. Not measured: Firefox, WebKit, hosted storage and C; none of these change A's outcome.

## Decision

Both buckets, `uploads` and `deliverables` ([ADR 0035](0035-upload-quarantine-bucket.md)), accept only these declared types (`allowed_mime_types`):

- Documents: `application/pdf`, `text/plain`, `text/csv`, `application/msword`, `application/vnd.openxmlformats-officedocument.wordprocessingml.document`, `application/vnd.ms-excel`, `application/vnd.openxmlformats-officedocument.spreadsheetml.sheet`, `application/vnd.ms-powerpoint`, `application/vnd.openxmlformats-officedocument.presentationml.presentation`, `application/vnd.oasis.opendocument.text`, `application/vnd.oasis.opendocument.spreadsheet`, `application/vnd.oasis.opendocument.presentation`
- Images: `image/png`, `image/jpeg`, `image/webp`, `image/gif`
- Other: `application/zip`, `audio/mpeg`, `video/mp4`

No `image/svg+xml`, `text/html`, `application/xhtml+xml`, `application/xml`, `text/xml`, JavaScript types or wildcards. Downloads stay forced (PR 2).

Measured in PR 1 through the Storage API on the real bucket (project files `porchlet-m3/pr1-measure/run1.txt`, step 6): `image/svg+xml`, `IMAGE/SVG+XML`, `text/html`, `application/xhtml+xml`, `application/xml`, `text/xml` and `text/javascript` got `415 InvalidMimeType`; `application/pdf` and `image/png; charset=x` were stored; a file of 10485761 bytes got `413`.

Storage's own check doesn't cover every write path: one Storage API path can store an object with a type the bucket refuses (measured in PR 1 on storage-api v1.96.0; details in the project files, `type-gap.mjs`). So `register_file`, which is what makes an object readable, checks the stored type itself: it must be exactly one on the bucket's list, with no parameters and in the same case, and a bucket with no list or an empty one (Storage reads both as any type) registers nothing. An object with another type stays unregistered, so no one can read or sign it (ADR 0033 decision 3). Measured with the check: that object can't be registered (`type-gap-run2.txt`). The S3 protocol, which the bucket also accepts, refuses every write with a user's session, `PutObject` and multipart uploads with or without a `ContentType`, locally and on hosted storage-api 1.100.0 (`s3-measure.mjs`, `s3-run-local.txt`, `s3-run-hosted.txt`).

## Consequences

- `register_file` is stricter than Storage's own check, which lower-cases the type and accepts parameters (`image/png; charset=x` was stored). Exact match keeps the rule simple and the same as the list; the cost is that an upload sent with parameters or in upper case is stored but can't be registered, so it is an orphan and counts toward the caps. With ADR 0035 the server sets the copy's type; it copies only a type exactly on the list, so such an upload is refused with a clear message, as below. The File API gives a file's `type` in lower case (https://www.w3.org/TR/FileAPI/#dfn-type); that browsers never add parameters to a picked file's type is unverified and PR 2 checks it. PR 2 sends that type as the upload's content type and tests that an upload with parameters is refused with a clear message.
- The checks are on the declared type only: Storage doesn't look at the bytes (S12). SVG bytes declared as PDF are stored and served as `application/pdf`, which Chromium didn't run (S14). The types on the list don't run script when opened inline in Chromium; Firefox and WebKit are checked by PR 2's E2E (the 415 refusals) and R3 (a PDF opened on hosted).
- Changing the list is a new migration, because the first migration refuses to run over a bucket with other settings (ADR 0033 decision 5). It is documented in `docs/settings.md`.
- pgTAP checks the exact list and that no SVG, HTML, XML, script or wildcard type is on it.
