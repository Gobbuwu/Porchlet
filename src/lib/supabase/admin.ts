import "server-only";
import { createClient } from "@supabase/supabase-js";

// The only place Porchlet's app code uses the Supabase secret key (ADR 0005, ADR 0024, ADR 0036;
// CI checks that nothing else reads it: scripts/ci/check-secret-key-use.sh). It does four things:
//   - sends invite emails, after create_invitation decided as the signed-in owner;
//   - stores a file's bytes, at the object_path add_file returned to the member's session;
//   - fetches a file's bytes, at the object_path of a stored row the member's session read;
//   - (#62) removes a file's bytes, after start_delete committed.
// It never takes a path, bucket or id from the request: callers pass only a path a row gave them in
// the same request (ADR 0036 decision 3). No other Storage call (list, copy, move, signed links).

export type InviteEmailResult = "sent" | "has-account" | "failed";

/** The bucket ADR 0036 makes; private, with no Storage policy for any login. */
const BUCKET = "deliverables";

/** How long a store or fetch may take before the server gives up (ADR 0036 decision 2). */
export const STORE_TIMEOUT_MS = 60_000;

function adminClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SECRET_KEY;
  if (!url || !key) return null;
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: fetchWithTimeout },
  });
}

// Every request gets STORE_TIMEOUT_MS to answer: a store still sending its body then is aborted, so
// it can't land long after its add_file (ADR 0036, invariant I4; measured locally: an aborted store
// never lands, M3.md section 20). The timer stops once the response headers are in, so a download's
// body, which the route streams to a browser at the browser's pace, is never cut. A signal the
// caller passed still applies.
async function fetchWithTimeout(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(new DOMException("store timeout", "TimeoutError")), STORE_TIMEOUT_MS);
  const signal = init?.signal ? AbortSignal.any([init.signal, timeout.signal]) : timeout.signal;
  try {
    return await fetch(input, { ...init, signal, redirect: "error" });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Asks Supabase Auth to email an invitation to an address with no account yet. `link` is the
 * Porchlet invite link; the email template puts it in its own link's `invite` parameter.
 * Supabase Auth answers 422 email_exists for an address that already has an account (measured,
 * M2.md D2): the owner sends the link themselves then.
 */
export async function sendInviteEmail(email: string, link: string): Promise<InviteEmailResult> {
  const admin = adminClient();
  if (!admin) {
    console.warn("invite email not sent: NEXT_PUBLIC_SUPABASE_URL or SUPABASE_SECRET_KEY is not set");
    return "failed";
  }
  const { error } = await admin.auth.admin.inviteUserByEmail(email, { redirectTo: link });
  if (!error) return "sent";
  if (error.code === "email_exists") return "has-account";
  // Status and code only: never the address.
  console.warn(`invite email failed: status=${error.status} code=${error.code}`);
  return "failed";
}

/**
 * Stores a file's bytes at `objectPath`, which must be the object_path add_file just returned to
 * the member's session. Never overwrites (no upsert). True once Storage has the bytes.
 * Stored as `contentType`, the type add_file accepted: storage-js sends a Blob as a multipart part
 * whose type is the Blob's own, and Storage records that, not the contentType option (measured,
 * issue #61: a File the browser typed application/x-zip-compressed was refused with 415 although
 * contentType was application/zip). So the bytes go in a Blob of the accepted type.
 */
export async function storeFile(objectPath: string, body: Blob, contentType: string): Promise<boolean> {
  const admin = adminClient();
  if (!admin) {
    console.warn("file store failed: NEXT_PUBLIC_SUPABASE_URL or SUPABASE_SECRET_KEY is not set");
    return false;
  }
  try {
    const typed = new Blob([body], { type: contentType });
    const { error } = await admin.storage.from(BUCKET).upload(objectPath, typed, { contentType, upsert: false });
    if (!error) return true;
    // Status codes and Storage's error name only: never the path or the file's name.
    console.warn(`file store failed: status=${error.status} code=${error.statusCode} error=${error.name}`);
  } catch (e) {
    console.warn(`file store failed: ${e instanceof Error ? e.name : "unknown"}`);
  }
  return false;
}

/**
 * Fetches a file's bytes as a stream, from the object_path of a stored row that the member's own
 * session has just read. "missing" when Storage has no object there; null when the fetch failed.
 */
export async function fetchFile(objectPath: string): Promise<ReadableStream<Uint8Array> | "missing" | null> {
  const admin = adminClient();
  if (!admin) {
    console.warn("file fetch failed: NEXT_PUBLIC_SUPABASE_URL or SUPABASE_SECRET_KEY is not set");
    return null;
  }
  try {
    const { data, error } = await admin.storage.from(BUCKET).download(objectPath, {}, { cache: "no-store" }).asStream();
    if (!error && data) return data;
    // storage-api answers a missing object with statusCode 404 (as HTTP 400 or 404).
    if (error?.status === 404 || error?.statusCode === "404") return "missing";
    console.warn(`file fetch failed: status=${error?.status} code=${error?.statusCode} error=${error?.name}`);
  } catch (e) {
    console.warn(`file fetch failed: ${e instanceof Error ? e.name : "unknown"}`);
  }
  return null;
}

/**
 * Removes the objects at `objectPaths`, each of which must be an object_path start_delete just returned
 * to the member's session (issue #62, ADR 0036 decision 5). True once Storage answers without an
 * error; an object already gone counts too, since finish_delete then checks that none is there.
 */
export async function removeFiles(objectPaths: string[]): Promise<boolean> {
  const admin = adminClient();
  if (!admin) {
    console.warn("file remove failed: NEXT_PUBLIC_SUPABASE_URL or SUPABASE_SECRET_KEY is not set");
    return false;
  }
  try {
    const { error } = await admin.storage.from(BUCKET).remove(objectPaths);
    if (!error) return true;
    // Status codes and Storage's error name only: never the path.
    console.warn(`file remove failed: status=${error.status} code=${error.statusCode} error=${error.name}`);
  } catch (e) {
    console.warn(`file remove failed: ${e instanceof Error ? e.name : "unknown"}`);
  }
  return false;
}
