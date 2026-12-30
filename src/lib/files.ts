// Files (M3, ADR 0036): what the project page and the download route share.

export type FileState = "storing" | "stored" | "deleting";

/** The cap add_file applies (issue #61, ADR 0036): 4 MiB. The form checks it too, before posting. */
export const MAX_FILE_BYTES = 4 * 1024 * 1024;

/**
 * How long a storing row shows "uploading": the server's 60 s store timeout
 * (src/lib/supabase/admin.ts, STORE_TIMEOUT_MS), which starts after add_file set created_at, plus
 * finish_upload and room for the app server's clock to differ from the database's.
 */
const UPLOADING_FOR_MS = 90_000;

/**
 * How a file that can't be downloaded is shown, in the same words on the project page and the
 * download route (ADR 0036 decision 4): a storing row is "uploading" until its store's time has
 * passed (UPLOADING_FOR_MS), then "upload failed"; a deleting row is "file missing" (so is a stored row whose object
 * is gone, which only the download finds out). null for a stored row.
 */
export function fileStatus(state: FileState, createdAt: string, now = Date.now()): string | null {
  if (state === "stored") return null;
  if (state === "deleting") return "file missing";
  return now - Date.parse(createdAt) < UPLOADING_FOR_MS ? "uploading" : "upload failed";
}

/**
 * Content-Disposition for a download: always an attachment, with the stored name as RFC 6266
 * `filename*` (UTF-8, RFC 8187 encoding) and a plain-ASCII `filename` fallback for old clients.
 * Names pass the text rule (ADR 0039), so they hold no controls or line breaks; the fallback also
 * replaces quotes, backslashes and anything outside printable ASCII.
 */
export function contentDisposition(name: string): string {
  const fallback = name.replace(/[^\x20-\x7E]|["\\]/g, "_");
  // RFC 8187 attr-char: ALPHA / DIGIT / "!" / "#" / "$" / "&" / "+" / "-" / "." / "^" / "_" / "`" / "|" / "~".
  // encodeURIComponent leaves ' ( ) * unencoded, which attr-char doesn't allow.
  const encoded = encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}

/** The types that show themselves in an <img> (ADR 0074), and the only ones a preview can be. */
export const IMAGE_TYPES: readonly string[] = ["image/png", "image/jpeg", "image/webp", "image/gif"];

/** A small copy for the frames (ADR 0074 decision 8): these limits are add_file's. */
export const SMALL_COPY = { width: 800, bytes: 100_000, types: ["image/webp", "image/jpeg"] } as const;
