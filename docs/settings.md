# Settings

Each setting a Porchlet deployment has, its secure default and where it is set (NIST SSDF PW.9.1, PW.9.2). Sections are added as each milestone builds its settings; the full list is part of the 1.0 definition of done (`docs/definition-of-done-1.0.md`, item 7).

## Files (M3)

| Setting | Default | Where | Notes |
|---|---|---|---|
| Bucket | `deliverables`, private | Migration `20261129000000_files.sql` | Created by the migration. If a bucket of that name already exists with other settings, the migration stops instead of keeping or rewriting it ([ADR 0033](adr/0033-storage-design.md)) |
| Largest file | 10 MiB (10485760 bytes) | Bucket `file_size_limit` | Storage refuses larger uploads with `413`; `start_upload` reads the limit from the bucket |
| Accepted file types | PDF, plain text, CSV, Word, Excel, PowerPoint, OpenDocument, PNG, JPEG, WebP, GIF, ZIP, MP3, MP4 | Bucket `allowed_mime_types` | No SVG, HTML, XHTML, XML or script types, so no uploaded file runs script on the storage origin ([ADR 0034](adr/0034-accepted-file-types.md)). Change it with a new migration |
| Storage per workspace | 200 MiB (209715200 bytes) | `workspaces.storage_quota_bytes` | Counts registered files plus uploads in progress (their declared size) |
| Uploads per user | 30 per hour | `start_upload` | Counts every upload started, registered or not |
| Never-registered uploads per user | 30 per 24 hours | `start_upload` | Open or expired slots never registered; bounds orphans to 300 MiB per user per day until M5's cleanup ([ADR 0033](adr/0033-storage-design.md), Consequences) |
| One member's open reservations | Half the workspace's storage, or one largest file if that is more | `start_upload` | So one member can't keep the others from uploading, and a small quota still takes one file. Keep the quota at least twice the largest file, or one member can hold it all for 2 hours 10 minutes |
| Upload slot rows kept | 24 hours | `start_upload` deletes older ones | For the daily count; a slot is usable for 2 hours 10 minutes |
| Upload link window | 5 minutes | `private.open_upload_paths` | A signed upload link can be made only in a slot's first 5 minutes |
| Upload slot lifetime | 2 hours 10 minutes | `private.upload_slots.expires_at` | The link window, Storage's signed upload token (7200 s) and a 5-minute margin for clock drift between Storage instances, so every link dies before its slot ([ADR 0033](adr/0033-storage-design.md)) |
| Earliest file removal | 2 hours 10 minutes after its upload started | `private.deletable_object_ids` | While the slot lives its link could write the freed path again |
