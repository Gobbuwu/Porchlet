import { createClient as createSupabaseClient } from "@supabase/supabase-js";
import { headers } from "next/headers";
import { authErrorCode, GENERIC_ERROR, type MessageCode, TOO_MANY_ATTEMPTS } from "@/lib/auth/messages";
import { releaseLimits, RULES, takeLimits } from "@/lib/auth/rate-limit";
import { securityLog } from "@/lib/security-log";
import { supabaseEnv, supabaseFetch } from "@/lib/supabase/config";
import type { createClient } from "@/lib/supabase/server";
import { visitorIp } from "@/lib/visitor-ip";

type Supabase = Awaited<ReturnType<typeof createClient>>;
type AuthErrorLike = { status?: number; code?: string };

/**
 * Asks for the signed-in user's current password before a change to how the account is protected
 * (ASVS 5.0.0 7.5.1 and 7.5.2; ADR 0052 for account deletion, ADR 0069 for the rest). Checked by a
 * separate client that keeps no session, under the login-failure limits (ADR 0015): the attempt takes
 * its slot before the check and gives it back when the password is right (ADR 0022), so the sixth
 * wrong try in a row is refused even with the right password. Returns the message to show, or null.
 */
export async function passwordProblem(
  supabase: Supabase,
  password: string,
  log: (step: string, error: AuthErrorLike) => void,
): Promise<MessageCode | null> {
  const claims = (await supabase.auth.getClaims()).data?.claims;
  const email = typeof claims?.email === "string" ? claims.email : "";
  const problem = (await check(supabase, email, password, log)) ?? ((await recordIdentityCheck(supabase)) ? null : GENERIC_ERROR);
  securityLog("password-check", problem ? "failure" : "success", { user: claims?.sub, reason: problem ?? undefined });
  return problem;
}

/**
 * Tells the database that this server just checked who is asking (ADR 0072). It lets one change to the
 * account's protection through within a minute; without it the database refuses them all, so that a
 * session's token used past this app can't make one.
 */
export async function recordIdentityCheck(supabase: Supabase): Promise<boolean> {
  const { data, error } = await supabase.rpc("record_identity_check", { p_key: process.env.RATE_LIMIT_KEY ?? "" });
  if (data === true) return true;
  console.error(`identity check not recorded: ${error ? `code=${error.code || "none (network?)"}` : "key refused"}`);
  return false;
}

async function check(
  supabase: Supabase,
  email: string,
  password: string,
  log: (step: string, error: AuthErrorLike) => void,
): Promise<MessageCode | null> {
  if (!email) return GENERIC_ERROR;
  if (!password) return "current-password-required";

  const taken = await takeLimits(supabase, await visitorIp(await headers()), RULES.loginFailures(email));
  if (taken.status === "limited") return TOO_MANY_ATTEMPTS;
  if (taken.status === "unavailable") return GENERIC_ERROR;

  const { url, key } = supabaseEnv();
  const checker = createSupabaseClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: supabaseFetch },
  });
  const { error } = await checker.auth.signInWithPassword({ email, password });
  if (error) {
    log("confirm-password", error);
    // A 429 means Supabase refused before checking the password, so it wasn't a guess.
    if (error.status === 429) await releaseLimits(supabase, taken.hits);
    return error.code === "invalid_credentials" ? "current-password-wrong" : authErrorCode(error);
  }
  await releaseLimits(supabase, taken.hits);
  // The check's own session would otherwise show in the person's list of sessions.
  const { error: closed } = await checker.auth.signOut({ scope: "local" });
  if (closed) log("confirm-password-signout", closed);
  return null;
}
