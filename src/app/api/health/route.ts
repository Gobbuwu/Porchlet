import { connection } from "next/server";
import { supabaseEnv } from "@/lib/supabase/config";
import { isUnavailableStatus, logUnavailable } from "@/lib/supabase/unavailable";

// Health check for hosts and uptime monitors (ADR 0058 decision 2, spec #147 D12, threat T11).
// 200 `{"status":"ok"}` when the app reaches its database through Supabase, else 503
// `{"status":"unavailable"}`; never any other body, never cached, no session, no cookie, and no
// rate limit of Porchlet's own (the host's limits apply).
//
// One call to `public.setup_locked()` with the publishable key: it needs no session and returns one
// boolean. Any answer from PostgREST below 500 counts as "reachable", even a refusal: the check is
// whether the database answers, and PostgREST itself answers 503 when it can't reach Postgres. A
// network error, a timeout or a 5xx is "unavailable" (the same rule as the pages, unavailable.ts).
const HEADERS = { "Cache-Control": "no-store" };
const TIMEOUT_MS = 5000;

export async function GET() {
  // Runs at request time, never prerendered at build.
  await connection();
  const body = (await reachable()) ? { status: "ok" } : { status: "unavailable" };
  return Response.json(body, { status: body.status === "ok" ? 200 : 503, headers: HEADERS });
}

async function reachable(): Promise<boolean> {
  try {
    const { url, key } = supabaseEnv();
    const res = await fetch(`${url}/rest/v1/rpc/setup_locked`, {
      method: "POST",
      headers: { apikey: key, "Content-Type": "application/json" },
      body: "{}",
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    await res.body?.cancel();
    if (!isUnavailableStatus(res.status)) return true;
    logUnavailable("health", { status: res.status });
  } catch (error) {
    logUnavailable("health", error);
  }
  return false;
}
