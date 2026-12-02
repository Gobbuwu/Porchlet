# 0034. Accepted file types: an allowlist without SVG, HTML, XHTML or XML

- Status: Accepted (2026-11-29, Gobbu chose M3.md D2 option A at 06:21 UTC). First written for PR #42 (closed unmerged 2026-12-01, branch `claude/project-thread-cvl6hl`) and brought to `main` by issue #58 (spec #48), updated for server-only storage ([ADR 0036](0036-server-only-storage.md)): the list is unchanged; who checks it and how downloads are served changed. Built by #61 (the list on the bucket and in `add_file`), on the bucket #60 creates.

## Context

The list was chosen when downloads were going to be 60-second signed Storage links. The M3 plan measured on the local stack (storage-api v1.96.0, Chromium 158; M3.md section 2) that the link's `download` parameter isn't covered by its signature, so a link holder can drop it and open the file inline (S10). Storage serves a file as the type it was declared with, except `text/html`, which it serves as `text/plain` (S11). A script in a file declared `image/svg+xml`, `application/xhtml+xml`, `application/xml` or `text/xml` ran inline; HTML, plain text and SVG bytes declared as PDF didn't (S14). Storage checks only the declared type, never the bytes (S12).

ADR 0036 removes signed links: Porchlet's server streams every download as an attachment with `X-Content-Type-Options: nosniff` and `Content-Security-Policy: sandbox`, which is option C below. The allowlist stays as a second layer, so a mistake in one of those headers, or a browser that opens an attachment inline, still meets no script-capable type.

## Options

| Option | Cost | Coverage |
|---|---|---|
| **A. Allowlist without the script-capable types, plus C's headers (chosen)** | People zip an SVG, HTML or XML file to send it. The list is a setting to document | Two layers: no script-capable type is stored, and every download is a sandboxed attachment |
| A2. As A, plus `text/html` | Relies on Storage rewriting HTML to `text/plain` for any path that serves it, which Porchlet doesn't control | Not measured on hosted, Firefox or WebKit |
| B. Any type, forced download only | None | A link holder opened SVG or XHTML inline (S10, S11) under the signed-link design |
| C. Any type, downloads streamed by the app with `nosniff`, `attachment` and a sandbox CSP | Every download passes through a function | One layer only |

Measured: A, A2 and B in Chromium on the local stack (S9 to S14). Not measured: Firefox, WebKit and hosted storage for the inline cases; with A none of the script-capable types is stored, so those don't change A's outcome.

## Decision

The `deliverables` bucket accepts only these declared types (`allowed_mime_types`), and `add_file` refuses any other with `type_not_allowed`:

- Documents: `application/pdf`, `text/plain`, `text/csv`, `application/msword`, `application/vnd.openxmlformats-officedocument.wordprocessingml.document`, `application/vnd.ms-excel`, `application/vnd.openxmlformats-officedocument.spreadsheetml.sheet`, `application/vnd.ms-powerpoint`, `application/vnd.openxmlformats-officedocument.presentationml.presentation`, `application/vnd.oasis.opendocument.text`, `application/vnd.oasis.opendocument.spreadsheet`, `application/vnd.oasis.opendocument.presentation`
- Images: `image/png`, `image/jpeg`, `image/webp`, `image/gif`
- Other: `application/zip`, `audio/mpeg`, `video/mp4`

No `image/svg+xml`, `text/html`, `application/xhtml+xml`, `application/xml`, `text/xml`, JavaScript types or wildcards.

`add_file` compares the declared type exactly: one entry of the list, same case, no parameters. Storage's own check is looser (it lower-cases the type and accepted `image/png; charset=x`, S12), and PR #42 measured one Storage API path (a REST copy with `copyMetadata: false`) that stored a type the bucket refuses (storage-api v1.96.0; project files `porchlet-m3/pr1-measure/type-gap.mjs`, `type-gap-run1.txt`). Under ADR 0036 no member can reach any Storage path, and the server stores only after `add_file` accepted the type, so the RPC's exact check is the rule and the bucket's list is the second layer. The server stores with the type `add_file` accepted and serves that same stored type.

## Consequences

- An upload whose browser-declared type has parameters or upper case is refused with a clear message. The File API gives a file's `type` in lower case (https://www.w3.org/TR/FileAPI/#dfn-type); that browsers never add parameters to a picked file's type is **unverified**, and #61's E2E checks it on three browsers.
- The checks are on the declared type only. SVG bytes declared as PDF are stored and served as `application/pdf`; with `nosniff` the browser keeps that type, and Chromium didn't run such a file (S14). Downloads are attachments, so nothing opens in Porchlet's origin. Firefox and WebKit run the refusals and the download headers in #61 and #64's E2E.
- Changing the list is a new migration, because the bucket migration stops over a bucket with other settings (ADR 0036). It is documented in `docs/settings.md` when the bucket lands.
- pgTAP checks the exact list on the bucket, that `add_file` refuses every type off it by its error key, and that no SVG, HTML, XML, script or wildcard type is on it.
