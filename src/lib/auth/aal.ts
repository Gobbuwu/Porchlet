import { redirect } from "next/navigation";
import { answerUrl, type Outcome } from "@/lib/form-answer";
import type { createClient } from "@/lib/supabase/server";
import { isUnavailable, logUnavailable } from "@/lib/supabase/unavailable";

type Supabase = Awaited<ReturnType<typeof createClient>>;

// What the session still owes before it may open protected pages (ADR 0050 decision 4):
// - "none": it is at AAL2, or its user has no verified factor.
// - "required": AAL1, and the user has a verified factor.
// - "unknown": Supabase Auth couldn't say. Callers treat it like "required" (fail closed): a session
//   isn't let through on an error, and the /mfa page shows the error instead of bouncing back.
// - "unavailable": "unknown" because Supabase Auth couldn't be reached (unavailable.ts). Also
//   fail closed; the proxy and /mfa show the unavailable page instead.
export type SecondFactorStep = "none" | "required" | "unknown" | "unavailable";

/** Asks Supabase Auth, with the access token (not the cookie, which the visitor can edit). */
export async function secondFactorStep(supabase: Supabase, accessToken?: string): Promise<SecondFactorStep> {
  const token = accessToken ?? (await supabase.auth.getSession()).data.session?.access_token;
  if (!token) return "unknown";
  const { data, error } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel(token);
  if (isUnavailable(error)) {
    logUnavailable("second factor", error);
    return "unavailable";
  }
  if (error || !data) return "unknown";
  return data.nextLevel === "aal2" && data.currentLevel !== "aal2" ? "required" : "none";
}

/** `/mfa?next=` for `path`. */
export function mfaUrl(path: string): string {
  return `/mfa?${new URLSearchParams({ next: path })}`;
}

// A redirect from a Server Action renders its target without the proxy (ADR 0018, 0053), so every
// action that sends a session to a protected page (/w, /settings, /invite, /files) goes through
// this: an AAL1 session whose user has a verified factor (or whose level can't be told) is sent to
// /mfa first, with the page and its answer as `next`.
export async function redirectToProtected(
  supabase: Supabase,
  page: string,
  outcome: Pick<Outcome, "error" | "notice"> = {},
  accessToken?: string,
): Promise<never> {
  const target = answerUrl(page, outcome);
  redirect((await secondFactorStep(supabase, accessToken)) === "none" ? target : mfaUrl(target));
}
