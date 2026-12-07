import { redirect } from "next/navigation";

// When the app can't reach Supabase (a paused project, an outage, a network error), a page is the
// fixed "unavailable" page with status 503 and `Retry-After: 300` (ADR 0058, spec #147 D11). This
// file is the one place that decides what "can't reach Supabase" means; the proxy, the pages and
// /api/health all ask it.

export const UNAVAILABLE_PATH = "/unavailable";
export const HEALTH_PATH = "/api/health";
export const UNAVAILABLE_TEXT = "This service is unavailable right now. Try again in a few minutes.";
export const RETRY_AFTER_SECONDS = "300";

/**
 * The page itself: status 503, `Retry-After`, never cached, the fixed text and nothing else. It is a
 * complete document with one nonce'd style (the policy allows no other inline style), so it needs
 * no build asset and no Supabase call.
 */
export function unavailableResponse(nonce: string, csp: string): Response {
  const html =
    `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex">` +
    `<title>Unavailable · Porchlet</title>` +
    `<style nonce="${nonce}">:root{color-scheme:light dark;font-family:system-ui,sans-serif}` +
    `body{margin:0;padding:1rem}main{max-width:26rem;margin:2rem auto}</style></head>` +
    `<body><main><h1>Unavailable</h1><p>${UNAVAILABLE_TEXT}</p></main></body></html>`;
  return new Response(html, {
    status: 503,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Retry-After": RETRY_AFTER_SECONDS,
      "Cache-Control": "no-store",
      "Content-Security-Policy": csp,
    },
  });
}

/** A response status that means Supabase didn't answer: no response at all (0) or a server error. */
function isUnavailableStatus(status: number): boolean {
  return status === 0 || status >= 500;
}

/**
 * Whether a Supabase client call failed because Supabase is unreachable, not because the request
 * was refused. `error` is a client error (Auth errors carry `name` and `status`; PostgREST errors
 * carry neither, so pass the result's `status` too).
 */
export function isUnavailable(error: unknown, status?: number): boolean {
  if (!error || typeof error !== "object") return false;
  const { name, status: errorStatus } = error as { name?: unknown; status?: unknown };
  // Auth turns a network failure, and a 502, 503 or 504, into this error.
  if (name === "AuthRetryableFetchError") return true;
  const code = typeof status === "number" ? status : errorStatus;
  return typeof code === "number" && isUnavailableStatus(code);
}

/** Logs the cause server-side. Nothing of it reaches the browser. */
export function logUnavailable(where: string, error: unknown): void {
  const e = (error ?? {}) as { name?: unknown; status?: unknown; message?: unknown };
  console.warn(`supabase unavailable: ${where}: name=${String(e.name)} status=${String(e.status)} message=${String(e.message)}`);
}

/**
 * For a Server Component or route: sends the visitor to the unavailable page when `error` says
 * Supabase is unreachable, and does nothing otherwise. (The proxy answers that path itself, with
 * status 503: a page can't set its own status.)
 */
export function redirectIfUnavailable(where: string, error: unknown, status?: number): void {
  if (!isUnavailable(error, status)) return;
  logUnavailable(where, error);
  redirect(UNAVAILABLE_PATH);
}
