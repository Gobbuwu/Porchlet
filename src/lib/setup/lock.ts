import "server-only";
import { createClient } from "@supabase/supabase-js";
import { connection } from "next/server";
import { supabaseEnv, supabaseFetch } from "@/lib/supabase/config";

// A Supabase client with no session, for what /setup does before anyone is signed in: the lock
// check and the rate limit (public.setup_locked and public.rate_limit_take are open to anon).
export async function anonClient() {
  // Wait for the request first: the build then needs no env, and nothing here is prerendered.
  await connection();
  const { url, key } = supabaseEnv();
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: supabaseFetch },
  });
}

/**
 * Whether setup is locked (spec #147 D7). Fails closed: any error reading it counts as locked, so
 * /setup answers 404 when it can't tell. Read on every request to /setup and before every action.
 */
export async function setupLocked(supabase: Awaited<ReturnType<typeof anonClient>>): Promise<boolean> {
  const { data, error } = await supabase.rpc("setup_locked");
  if (error) {
    console.warn(`setup: lock check failed: code=${error.code || "none (network?)"}`);
    return true;
  }
  return data !== false;
}
