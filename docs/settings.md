# Settings

Each setting a Porchlet deployment has, its secure default and where it is set (NIST SSDF PW.9.1, PW.9.2). Sections are added as each milestone builds its settings; the full list is part of the 1.0 definition of done (`docs/definition-of-done-1.0.md`, item 7).

## Files (M3)

| Setting | Default | Where | Notes |
|---|---|---|---|
| Buckets | `uploads` (quarantine) and `deliverables` (the files), both private | Migration `20261129000000_files.sql` | Created by the migration with the same size limit and type list. Clients write only `uploads`; Porchlet's server copies each upload into `deliverables` ([ADR 0035](adr/0035-upload-quarantine-bucket.md)). If a bucket of either name already exists with other settings, the migration stops instead of keeping or rewriting it ([ADR 0033](adr/0033-storage-design.md)) |
| Largest file | 10 MiB (10485760 bytes) | Both buckets' `file_size_limit` | Storage refuses larger uploads with `413`; `start_upload` reads the limit from the bucket |
| Accepted file types | PDF, plain text, CSV, Word, Excel, PowerPoint, OpenDocument, PNG, JPEG, WebP, GIF, ZIP, MP3, MP4 | Both buckets' `allowed_mime_types` | No SVG, HTML, XHTML, XML or script types, so no uploaded file runs script on the storage origin ([ADR 0034](adr/0034-accepted-file-types.md)). Change it with a new migration |
| Storage per workspace | 200 MiB (209715200 bytes) | `workspaces.storage_quota_bytes` | Counts registered files plus uploads in progress (their declared size) |
| Uploads per user | 30 per hour | `start_upload` | Counts every upload started, registered or not |
| Never-registered uploads per user | 30 per 24 hours | `start_upload` | Open or expired slots never registered; bounds orphans to 300 MiB per user per day until M5's cleanup ([ADR 0033](adr/0033-storage-design.md), Consequences) |
| One member's open reservations | Half the workspace's storage, or one largest file if that is more | `start_upload` | So one member can't keep the others from uploading, and a small quota still takes one file. Keep the quota at least twice the largest file, or one member can hold it all for 2 hours |
| Upload slot rows kept | 24 hours | `start_upload` deletes older ones | For the daily count; a slot is usable for 2 hours |
| Upload slot lifetime | 2 hours | `private.upload_slots.expires_at` | The time a client has to upload and have the file registered; it only reserves quota. Storage's own upload link lifetime (its `UPLOAD_SIGNED_URL_EXPIRATION_TIME` setting; 7200 s measured locally, M3.md S5) doesn't affect any rule: a link writes only into the quarantine bucket ([ADR 0035](adr/0035-upload-quarantine-bucket.md)) |
| Names people type | Workspaces 1 to 80, projects 1 to 120, display names 0 to 80, file names 1 to 200, comments 1 to 2,000 characters | `private.valid_text` | No controls, line or paragraph separators or bidi controls, no blank at either end, at least one visible character ([ADR 0033](adr/0033-storage-design.md) decision 9). The M3 migration changes no stored name: if a workspace name, project name or display name stored before it breaks the rule, it stops, applies nothing and lists the rows by table and id. Rename each one in the SQL Editor (for example `update public.projects set name = 'New name' where id = '<listed id>'`), then run it again |
