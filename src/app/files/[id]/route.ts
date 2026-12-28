import { DOWNLOAD_CSP } from "@/lib/csp";
import { contentDisposition, type FileState, fileStatus } from "@/lib/files";
import { fetchFile } from "@/lib/supabase/admin";
import { securityLog } from "@/lib/security-log";
import { createClient } from "@/lib/supabase/server";
import { isUuid } from "@/lib/workspaces";

// A file's download (issue #60, ADR 0036 decision 4). The row is read with the member's own
// session first: if RLS hides it, the answer is 404, the same as for an id that doesn't exist
// (threat model T1). Only a stored row is served: the server fetches the bytes with the secret key,
// at that row's object_path and nowhere else, and streams them as an attachment that can't run in
// Porchlet's origin. Other states answer in the words the project page uses. GET only: it writes
// nothing (T13).

type Row = { name: string; content_type: string; state: FileState; object_path: string; created_at: string };

// Every answer from this route: never cached, never sniffed, never a document with any power.
const BASE_HEADERS = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy": DOWNLOAD_CSP,
} as const;

function text(status: number, body: string): Response {
  return new Response(body, { status, headers: { ...BASE_HEADERS, "Content-Type": "text/plain; charset=utf-8" } });
}

const NOT_FOUND = () => text(404, "Not found.");
const STATUS_TEXT: Record<string, string> = {
  uploading: "This file is still uploading. Try again in a minute.",
  "upload failed": "This file's upload failed. Upload it again.",
  "file missing": "This file is missing.",
};

export async function GET(_request: Request, ctx: RouteContext<"/files/[id]">): Promise<Response> {
  const { id } = await ctx.params;
  if (!isUuid(id)) return NOT_FOUND();
  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getClaims();
  // The proxy sends signed-out visitors to log in; a session it couldn't confirm gets the 404.
  if (!auth?.claims?.sub) return NOT_FOUND();

  const { data: row, error } = await supabase
    .from("files")
    .select("name, content_type, state, object_path, created_at")
    .eq("id", id)
    .maybeSingle<Row>();
  if (error) {
    console.warn(`file download failed: code=${error.code}`);
    return text(500, "Something went wrong. Try again.");
  }
  if (!row) {
    securityLog("file-download", "failure", { reason: "not-allowed", user: auth.claims.sub });
    return NOT_FOUND();
  }
  const status = fileStatus(row.state, row.created_at);
  if (status !== null) return text(status === "file missing" ? 410 : 409, STATUS_TEXT[status]);

  const body = await fetchFile(row.object_path);
  if (body === "missing") return text(410, STATUS_TEXT["file missing"]);
  if (body === null) return text(502, "The file could not be fetched. Try again.");
  return new Response(body, {
    status: 200,
    headers: {
      ...BASE_HEADERS,
      // add_file only stores printable ASCII types; this guard keeps a bad row from breaking the
      // response (a header value outside Latin-1 makes Response throw).
      "Content-Type": /^[!-~]{1,255}$/.test(row.content_type) ? row.content_type : "application/octet-stream",
      "Content-Disposition": contentDisposition(row.name),
    },
  });
}
