import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";

// Porchlet's own per-visitor limits for the auth Server Actions (ADR 0015). Supabase Auth's
// limits are per caller IP, and here the caller is always this server, so they act only as a
// backstop shared by every visitor. These limits are per visitor IP, counted in Postgres by
// public.rate_limit_take (ADR 0022), which only accepts calls carrying RATE_LIMIT_KEY.

export type Rule = { scope: string; limit: number; windowSeconds: number };

const TEN_MINUTES = 600;

export const RULES = {
  // Failed logins. Each attempt takes a slot before the password is checked and gives it back
  // when the password proves right (ADR 0022), so parallel guesses can't all pass one check. Per
  // IP+email stops guessing one account's password; per IP stops spraying many accounts. Nothing
  // locks an account for everyone, so an attacker can't lock a victim out (as long as the visitor
  // IP is right, see src/lib/visitor-ip.ts: with too few trusted hops, visitors share one IP).
  loginFailures: (email: string): Rule[] => [
    { scope: `login-fail:${emailKey(email)}`, limit: 5, windowSeconds: TEN_MINUTES },
    { scope: "login-fail", limit: 20, windowSeconds: TEN_MINUTES },
  ],
  // Wrong two-factor codes (ADR 0050 decision 5): one bucket per account, whatever the visitor's
  // address (MFA_BUCKET_IP), so a guesser can't spread the 100 over many addresses. Taken before
  // each check and given back on a right code, as for logins.
  mfaFailures: (userId: string): Rule[] => [
    { scope: `mfa-fail:${createHash("sha256").update(userId).digest("hex").slice(0, 32)}`, limit: 100, windowSeconds: 86_400 },
  ],
  // A code is good once (ASVS 2.8.4). Supabase Auth accepts a TOTP code again in another session
  // (measured on the local stack, ticket #111 U6), so the app keeps the codes it has taken for the
  // 90 seconds in which a code can still be right (the step before, the current one and the next).
  // The attempt claims its code before Supabase checks it, so two posts of one code can't both pass,
  // and gives the claim back when Supabase refuses the code. The scope holds a hash, never the code.
  mfaCodeUsed: (factorId: string, code: string): Rule[] => [
    { scope: `mfa-used:${createHash("sha256").update(`${factorId}:${code}`).digest("hex").slice(0, 32)}`, limit: 1, windowSeconds: 90 },
  ],
  // Every attempt counts, since each one can send an email or change state.
  signUp: [{ scope: "signup", limit: 10, windowSeconds: TEN_MINUTES }],
  reset: [{ scope: "reset", limit: 5, windowSeconds: TEN_MINUTES }],
  verify: [{ scope: "verify", limit: 20, windowSeconds: TEN_MINUTES }],
  // Every post to the setup wizard, before it calls Supabase (ADR 0056 decision 7): the server is not a
  // free relay for guessing tokens against the Management API.
  setup: [{ scope: "setup", limit: 10, windowSeconds: TEN_MINUTES }],
  newPassword: [{ scope: "new-password", limit: 10, windowSeconds: TEN_MINUTES }],
} as const;

// The address given to rate_limit_take for a bucket that belongs to an account, not a visitor: it
// doesn't parse as an address, so the function files the hits under 'unknown'.
export const MFA_BUCKET_IP = "account";

// A hash, so the counters never hold an email address. Case-folded like Supabase Auth's lookup.
function emailKey(email: string): string {
  return createHash("sha256").update(email.trim().toLowerCase()).digest("hex").slice(0, 32);
}

// "ok" carries the ids of the hits taken, so a login can give them back (releaseLimits).
// `keyRefused` marks an "unavailable" that came from the database answering that the key matches no
// stored hash (none is stored yet on a fresh instance), as opposed to a missing IP or an RPC error.
export type LimitResult = { status: "ok"; hits: number[] } | { status: "limited" } | { status: "unavailable"; keyRefused?: true };

const KEY_REFUSED_LOGGED = Symbol.for("porchlet.rateLimitKeyRefusedLogged");

// On globalThis, so the bundles of Server Actions and pages that each hold a copy of this module log it once between them.
function logKeyRefusedOnce() {
  const g = globalThis as Record<symbol, unknown>;
  if (g[KEY_REFUSED_LOGGED]) return;
  g[KEY_REFUSED_LOGGED] = true;
  console.error("rate limit unavailable: key refused");
}

// Takes one attempt from every rule's bucket in one atomic step (public.rate_limit_take, ADR 0022):
// either every bucket had room and the attempt is counted in all of them, or nothing is counted and
// the answer is "limited". Fails closed: no signed visitor IP from the proxy, a missing key, a refused key
// or an RPC error all answer "unavailable".
export async function takeLimits(supabase: SupabaseClient, ip: string | null, rules: readonly Rule[]): Promise<LimitResult> {
  if (ip === null) {
    console.error("rate limit unavailable: no signed visitor IP from the proxy (TRUSTED_PROXY_HOPS must be a whole number from 1 to 10, and RATE_LIMIT_KEY set)");
    return { status: "unavailable" };
  }
  const key = process.env.RATE_LIMIT_KEY;
  if (!key) {
    console.error("rate limit unavailable: RATE_LIMIT_KEY is not set");
    return { status: "unavailable" };
  }
  const { data, error } = await supabase.rpc("rate_limit_take", {
    p_key: key,
    p_ip: ip,
    p_scopes: rules.map((r) => r.scope),
    p_limits: rules.map((r) => r.limit),
    p_windows: rules.map((r) => r.windowSeconds),
  });
  if (error || !Array.isArray(data) || !data.every((id) => typeof id === "number")) {
    // Never log the key or the IP. "key refused" is a standing condition (a fresh instance has no
    // stored hash), so it is logged once per process, not on every request (M5 #190).
    if (error) console.error(`rate limit unavailable: code=${error.code || "none (network?)"}`);
    else logKeyRefusedOnce();
    return error ? { status: "unavailable" } : { status: "unavailable", keyRefused: true };
  }
  return data.length ? { status: "ok", hits: data } : { status: "limited" };
}

// Gives back hits that takeLimits took. A failure only leaves the attempt counted, so it is logged
// and not passed on.
export async function releaseLimits(supabase: SupabaseClient, hits: readonly number[]): Promise<void> {
  const { data, error } = await supabase.rpc("rate_limit_release", {
    p_key: process.env.RATE_LIMIT_KEY ?? "",
    p_ids: hits,
  });
  if (error || typeof data !== "number") {
    console.error(`rate limit release failed: ${error ? `code=${error.code || "none (network?)"}` : "key refused"}`);
  }
}
