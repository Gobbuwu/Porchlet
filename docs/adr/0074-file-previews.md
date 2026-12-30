# 0074. File previews: images show themselves, an owner can add a picture to the rest

- Status: Accepted (2026-12-30, Gobbu, question 2; spec [#299](https://github.com/Gobbuwu/Porchlet/issues/299), D6 to D8, D21). Amended the same day, before any code: decisions 8 and 9 added, because a page of framed projects (ADR 0073) would load each picture in full, on every visit (Gobbu asked for the caching). Extends [ADR 0036](0036-server-only-storage.md); keeps the types of [ADR 0034](0034-accepted-file-types.md).

## Context

The Porch light look (ADR 0073) hangs the client's file under a lamp, and Porchlet shows no file today: `/files/[id]` sends every file as an attachment, with `nosniff` and a `sandbox; default-src 'none'` policy.

Measured on 2026-12-30 (Chromium, a local server sending the same three headers under the page policy's `img-src`): a WebP sent as an attachment with the sandbox policy still displays in an `<img>`, and the same bytes sent as `application/zip` do not. So a picture needs no second route and no weaker header.

## Decision

1. **Images show themselves** in an `<img>` that points at `/files/[id]`. The route and its headers don't change, so opening the address still downloads the file. Only PNG, JPEG, WebP and GIF are shown; SVG stays refused.
2. **A preview picture is a row in `files`** with `preview_of` set to its deliverable. It is stored, counted, backed up and removed by the code that already does so for every file. At most one per deliverable (a unique index on `preview_of` and `kind`, so decision 8 fits beside it).
3. **`add_file` decides** (ADR 0006): the caller owns the workspace; the target is a stored deliverable of the same active project, isn't an image and isn't itself a preview; the type is one of the four. Refusals: `not_allowed`, `preview_not_allowed`, `type_not_allowed`.
4. **It isn't a deliverable to anyone.** File lists leave it out, and `set_approval` refuses it with `not_allowed`.
5. **Deleting goes picture first.** The foreign key refuses to drop a file whose picture's row is still there, so no stored bytes can lose their row. Replacing is delete, then add.
6. **It has its own form.** One request can carry about 4.5 MB on both hosts (ADR 0036), so a 4 MB file and its picture can't arrive together.
7. **Porchlet never opens a PDF, Office file, video or ZIP** to make a preview. Without a picture the page shows a cover: the file's name, type and size.
8. **A small copy for the frames, made by the browser that uploads.** When an owner adds an image deliverable or a preview picture, the page draws it at most 800 px wide on a canvas and sends the result in the same request. It is a `files` row with `kind = 'small'` and `preview_of` set to the image it was made from:
   - WebP or JPEG, at most 100 KB. With its 4 MiB original it still fits the hosts' 4.5 MB request.
   - `add_file` accepts one per image, from an owner, and refuses a second one (`preview_not_allowed`). So it can't be used to upload freely, and it doesn't use up one of the 30 uploads an hour. It counts towards the 200 MB.
   - Decisions 4 and 5 hold for it: not listed, can't be approved, deleted before its original.
   - If it is missing (no JavaScript, a browser that can't draw the image, a failed store), the upload still succeeds and the frame shows the cover. A frame never loads the full image.
   - It is only used in frames. The page where a client approves always shows the file or its preview picture, so a small copy that doesn't match can't change what is approved.
9. **The browser keeps small copies for 12 hours.** `/files/[id]` answers for `kind = 'small'` with `Cache-Control: private, max-age=43200, immutable`. A file never changes under its id, so a newer file means a new address, and only that frame loads again. Full files and preview pictures keep `no-store`.
   - `private` keeps shared caches out: hosts and proxies store nothing.
   - 12 hours is the longest session (ADR 0062). Logging out sends `Clear-Site-Data: "cache"`, which Firefox 138, Safari 17 and later support and Chrome [lists as partial](https://caniuse.com/mdn-http_headers_clear-site-data_cache). What Chrome clears, and how long it takes, is **unverified**; #302 measures it.
   - ASVS 5.0.0 14.3.2 asks for `no-store` on sensitive data, so this is a deviation, for these copies only. What it costs: someone using the same browser within 12 hours of a session that ended without a log-out could open a small copy, if they find its random address. #302's code PR adds it to ADR 0071's table and `docs/asvs-level-2.md`.

## Options not taken

- **Previews made from PDFs**, on the server or in the browser: a parser that reads strangers' files is a new way in, and a browser one is far over the page weight limit.
- **A separate preview route that sends images inline**: a second path to the same bytes, with headers of its own to keep right.
- **A column holding the picture's storage path**: the quota, the deletes, the backup and the orphan script would each have to learn about it.
- **Asking the server on every visit whether a small copy is still allowed** (`no-cache` with an `ETag`): keeps the same bytes on the same disk, and each frame still waits for an answer.
- **Small copies made on the server**: an image library that reads strangers' files, and a native dependency to patch. Supabase's image service is on paid plans.

## Consequences

- A client downloads an image in full to see it, up to 4 MB. The page keeps its place, so nothing jumps. #309 measures whether that matters. The small copy is too small for a review.
- A picture can differ from the file it stands for. The client approves the file, so the page keeps the file's name and a download link beside it.
- The download log and limits treat a shown picture as the download it is.
