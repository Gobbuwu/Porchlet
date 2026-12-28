import type { SupabaseClient } from "@supabase/supabase-js";
import { GENERIC_ERROR, type MessageCode, TOO_MANY_ATTEMPTS } from "@/lib/auth/messages";
import { MFA_BUCKET_IP, releaseLimits, RULES, takeLimits } from "@/lib/auth/rate-limit";
import { securityLog } from "@/lib/security-log";

// Checks one TOTP code of a user's factor (ADR 0050 decision 5, ADR 0053), as every page that asks
// for a code does: /mfa (to sign in), and /settings (to turn a new factor on, and to remove one).
// Challenge and verify run with the user's own session, never the secret key (ADR 0005). On a right
// code Supabase Auth raises the session to AAL2 and the client stores it through its cookie hooks.
//
// Wrong codes are limited per account (RULES.mfaFailures): the attempt takes its slot before
// Supabase checks the code and gives it back when the code is right (ADR 0022), so over the limit
// even the right code is refused. A code that was already taken is wrong, whichever session sends it
// again (RULES.mfaCodeUsed).
export type CodeCheck = { ok: true } | { ok: false; error: MessageCode };

type AuthErrorLike = { status?: number; code?: string };

export async function checkMfaCode(...args: Parameters<typeof check>): Promise<CodeCheck> {
  const checked = await check(...args);
  securityLog("second-factor", checked.ok ? "success" : "failure", { user: args[1], reason: checked.ok ? undefined : checked.error });
  return checked;
}

async function check(
  supabase: SupabaseClient,
  userId: string,
  factorId: string,
  code: string,
  log: (step: string, error: AuthErrorLike) => void,
): Promise<CodeCheck> {
  const taken = await takeLimits(supabase, MFA_BUCKET_IP, RULES.mfaFailures(userId));
  if (taken.status === "limited") return { ok: false, error: TOO_MANY_ATTEMPTS };
  if (taken.status === "unavailable") return { ok: false, error: GENERIC_ERROR };
  // The failure slot stays counted, since to the visitor a reused code is one more wrong code.
  const claimed = await takeLimits(supabase, MFA_BUCKET_IP, RULES.mfaCodeUsed(factorId, code));
  if (claimed.status === "limited") return { ok: false, error: "mfa-code-wrong" };
  if (claimed.status === "unavailable") {
    await releaseLimits(supabase, taken.hits);
    return { ok: false, error: GENERIC_ERROR };
  }
  const slots = [...taken.hits, ...claimed.hits];
  const challenge = await supabase.auth.mfa.challenge({ factorId });
  if (challenge.error) {
    log("mfa-challenge", challenge.error);
    // Supabase refused before looking at a code, or the factor isn't the user's: no guess was made
    // when it was a 429, and a factor that doesn't exist is as wrong as a wrong code.
    if (challenge.error.status === 429) {
      await releaseLimits(supabase, slots);
      return { ok: false, error: TOO_MANY_ATTEMPTS };
    }
    if (challenge.error.status === 400 || challenge.error.status === 404) {
      await releaseLimits(supabase, claimed.hits);
      return { ok: false, error: "mfa-code-wrong" };
    }
    // Any other failure (a 5xx, a network error) says nothing about a code: both slots go back.
    await releaseLimits(supabase, slots);
    return { ok: false, error: GENERIC_ERROR };
  }
  const { error } = await supabase.auth.mfa.verify({ factorId, challengeId: challenge.data.id, code });
  if (error) {
    log("mfa-verify", error);
    if (error.status === 429) {
      await releaseLimits(supabase, slots);
      return { ok: false, error: TOO_MANY_ATTEMPTS };
    }
    // A server fault or a network failure (AuthRetryableFetchError, status 0 or none) says nothing
    // about the code: give both slots back.
    if (!error.status || error.status >= 500) {
      await releaseLimits(supabase, slots);
      return { ok: false, error: GENERIC_ERROR };
    }
    // Any other refusal is a wrong code (or a malformed one): it stays counted as a failure, and the
    // code's claim goes back, so the same text can be sent again if it turns out right later.
    await releaseLimits(supabase, claimed.hits);
    return { ok: false, error: "mfa-code-wrong" };
  }
  // Right: the failure slot goes back, the code's claim stays.
  await releaseLimits(supabase, taken.hits);
  return { ok: true };
}
