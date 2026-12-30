# 0074. File previews: images show themselves, an owner can add a picture to the rest

- Status: Accepted (2026-12-30, Gobbu, question 2; spec [#299](https://github.com/Gobbuwu/Porchlet/issues/299), D6 to D8). Extends [ADR 0036](0036-server-only-storage.md); keeps the types of [ADR 0034](0034-accepted-file-types.md).

## Context

The Porch light look (ADR 0073) hangs the client's file under a lamp, and Porchlet shows no file today: `/files/[id]` sends every file as an attachment, with `nosniff` and a `sandbox; default-src 'none'` policy.

Measured on 2026-12-30 (Chromium, a local server sending the same three headers under the page policy's `img-src`): a WebP sent as an attachment with the sandbox policy still displays in an `<img>`, and the same bytes sent as `application/zip` do not. So a picture needs no second route and no weaker header.

## Decision

1. **Images show themselves** in an `<img>` that points at `/files/[id]`. The route and its headers don't change, so opening the address still downloads the file. Only PNG, JPEG, WebP and GIF are shown; SVG stays refused.
2. **A preview picture is a row in `files`** with `preview_of` set to its deliverable. It is stored, counted, backed up and removed by the code that already does so for every file. At most one per deliverable (a unique index).
3. **`add_file` decides** (ADR 0006): the caller owns the workspace; the target is a stored deliverable of the same active project, isn't an image and isn't itself a preview; the type is one of the four. Refusals: `not_allowed`, `preview_not_allowed`, `type_not_allowed`.
4. **It isn't a deliverable to anyone.** File lists leave it out, and `set_approval` refuses it with `not_allowed`.
5. **Deleting goes picture first.** The foreign key refuses to drop a file whose picture's row is still there, so no stored bytes can lose their row. Replacing is delete, then add.
6. **It has its own form.** One request can carry about 4.5 MB on both hosts (ADR 0036), so a 4 MB file and its picture can't arrive together.
7. **Porchlet never opens a PDF, Office file, video or ZIP** to make a preview. Without a picture the page shows a cover: the file's name, type and size.

## Options not taken

- **Previews made from PDFs**, on the server or in the browser: a parser that reads strangers' files is a new way in, and a browser one is far over the page weight limit.
- **A separate preview route that sends images inline**: a second path to the same bytes, with headers of its own to keep right.
- **A column holding the picture's storage path**: the quota, the deletes, the backup and the orphan script would each have to learn about it.

## Consequences

- A client downloads an image in full to see it, up to 4 MB. The page keeps its place, so nothing jumps. Smaller copies would need an image library on the server, or Supabase's paid image service; #309 measures whether that matters.
- A picture can differ from the file it stands for. The client approves the file, so the page keeps the file's name and a download link beside it.
- The download log and limits treat a shown picture as the download it is.
