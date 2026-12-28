import { connection } from "next/server";
import { supabaseEnv } from "@/lib/supabase/config";
import { logUnavailable } from "@/lib/supabase/unavailable";

// Health check for hosts and uptime monitors (ADR 0058 decision 2, spec #147 D12, threat T11).
// 200 `{"status":"ok"}` when the app reaches its database through Supabase, else 503
// `{"status":"unavailable"}`; never any other body, never cached, no session, no cookie, and no
// rate limit of Porchlet's own (the host's limits apply).
//
// One call to `public.setup_locked()` with the publishable key: it needs no session and returns one
// boolean. "ok" is the function's own answer (200), or PostgREST's "no such function" (404,
// PGRST202) while the migration that adds it is not applied yet: both prove PostgREST reached the
// database's schema. Anything else is "unavailable": a network error, a timeout, a 5xx (PostgREST
// answers 503 when it can't reach Postgres), and also a 4xx from anything that isn't PostgREST.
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
      redirect: "error",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const text = await res.text();
    if (res.status === 200 || (res.status === 404 && isNoSuchFunction(text))) return true;
    logUnavailable("health", { status: res.status });
  } catch (error) {
    logUnavailable("health", error);
  }
  return false;
}

// PostgREST's error body when the function isn't in the schema cache.
function isNoSuchFunction(body: string): boolean {
  try {
    return (JSON.parse(body) as { code?: unknown }).code === "PGRST202";
  } catch {
    return false;
  }
}
