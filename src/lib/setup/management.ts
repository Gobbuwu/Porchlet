import "server-only";

// The setup wizard's calls to the Supabase Management API (ADR 0056, spec #147 D2 to D6). Each
// takes the operator's access token for the one request: it goes in the Authorization header and
// nowhere else. It is never stored, logged or returned, and nothing logged here comes from a
// response body or an error message either (the query endpoint's errors can quote a parameter, such
// as an email): a failed call logs the step, the HTTP status and the API's error code, nothing more. Statements are fixed
// text with values passed as `parameters`; no SQL is built from input.

export type Management = { base: string; ref: string; token: string };

const TIMEOUT_MS = 20_000;

type Reply = { status: number; body: unknown };

const loggedCodes = new Set<string>();

// status 0: no answer (network error, timeout, or a redirect, which is never followed so the token
// can't be sent on to another host).
async function call(m: Management, step: string, method: string, path: string, body?: unknown): Promise<Reply> {
  try {
    const res = await fetch(`${m.base}/v1/projects/${m.ref}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${m.token}`,
        accept: "application/json",
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: "manual",
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const parsed: unknown = await res.json().catch(() => undefined);
    if (res.status < 200 || res.status > 299) {
      // The status and the API's error code (a short fixed-shape word), never its message.
      const code = (parsed as { code?: unknown } | undefined)?.code;
      const named = typeof code === "string" && /^[A-Za-z0-9_.-]{1,64}$/.test(code) ? ` code=${code}` : "";
      // A refusal that names an API error code is a standing condition (the token lacks a
      // permission), so each code is logged once per process; one without a code is logged every time.
      if (named === "" || !loggedCodes.has(named)) console.warn(`setup: management api ${step} failed: status=${res.status}${named}`);
      if (named !== "") loggedCodes.add(named);
    }
    return { status: res.status, body: parsed };
  } catch {
    console.warn(`setup: management api ${step} failed: no answer`);
    return { status: 0, body: undefined };
  }
}

const ok = (r: Reply) => r.status >= 200 && r.status <= 299;

/** True when the token can read this project (decision 2): GET /v1/projects/{ref} answers 200. */
export async function checkToken(m: Management): Promise<boolean> {
  return (await call(m, "project", "GET", "")).status === 200;
}

/** True for the statuses a token gets when it lacks the permission for the call (after it was accepted for the project). */
export const isPermissionDenied = (status: number) => status === 401 || status === 403;

export type QueryResult = { rows: Record<string, unknown>[] } | { error: string; status: number };

/**
 * Runs one statement with parameters ($1, $2) as postgres (POST .../database/query). An error
 * carries the endpoint's message, which the caller matches against known keys and never shows or
 * logs.
 */
export async function runQuery(m: Management, step: string, query: string, parameters: readonly unknown[] = []): Promise<QueryResult> {
  const r = await call(m, step, "POST", "/database/query", { query, parameters });
  if (ok(r) && Array.isArray(r.body)) return { rows: r.body as Record<string, unknown>[] };
  const message = (r.body as { message?: unknown } | undefined)?.message;
  return { error: ok(r) ? "unexpected-answer" : typeof message === "string" ? message : `status ${r.status}`, status: r.status };
}

/** The project's Auth settings, or null when they can't be read. */
export async function getAuthConfig(m: Management): Promise<unknown> {
  const r = await call(m, "auth config read", "GET", "/config/auth");
  return ok(r) ? r.body : null;
}

/** Sends the settings in one PATCH: "ok" on a 2xx, "denied" on a 401 or 403, else "failed". */
export async function patchAuthConfig(m: Management, body: Record<string, unknown>): Promise<"ok" | "denied" | "failed"> {
  const r = await call(m, "auth config update", "PATCH", "/config/auth", body);
  return ok(r) ? "ok" : isPermissionDenied(r.status) ? "denied" : "failed";
}
