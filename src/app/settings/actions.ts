"use server";

import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { authErrorCode, GENERIC_ERROR } from "@/lib/auth/messages";
import { checkMfaCode } from "@/lib/auth/mfa-code";
import { decodePending, encodePending, enrolCookieName, setPendingCookie } from "@/lib/auth/mfa-enrol";
import { field, redirectWithAnswer } from "@/lib/form-answer";
import { isHttps } from "@/lib/http";
import { createClient } from "@/lib/supabase/server";
import { isUuid, nameProblem } from "@/lib/workspaces";
import { NAME_MAX, settingsForms } from "./forms";

// The two-factor forms of /settings (ADR 0050 decisions 4 and 6, ADR 0054), as Server Actions on
// plain forms, so they work without JavaScript (ADR 0018): each one answers with a redirect to the
// page. Everything runs as the signed-in user with the publishable key, never the secret key (ADR
// 0005). Server Actions can be posted without the proxy's page checks, so each one checks the session.

const PAGE = "/settings";
// Hidden and control characters, as in the text rule for names (ADR 0039).
const HIDDEN = /[\p{C}\p{Zl}\p{Zp}]/u;

async function signedIn() {
  const supabase = await createClient();
  const uid = (await supabase.auth.getClaims()).data?.claims?.sub;
  if (!uid) redirect(`/login?${new URLSearchParams({ next: PAGE })}`);
  return { supabase, uid };
}

type Supabase = Awaited<ReturnType<typeof createClient>>;

function logAuthError(step: string, error: { status?: number; code?: string }) {
  // Status and code only: never a code or a secret.
  console.warn(`auth ${step} failed: status=${error.status} code=${error.code}`);
}

// Removes the user's factors that were never confirmed: a set-up that was abandoned or started
// again. Supabase refuses to enrol a second factor with the same name while one is unverified, and
// allows removing an unverified factor at AAL1 (measured, M4.md section 6).
// Returns false when it could not tell which factors there are, or could not remove one.
async function dropUnverified(supabase: Supabase): Promise<boolean> {
  const { data, error: listError } = await supabase.auth.mfa.listFactors();
  if (listError) {
    logAuthError("mfa-list", listError);
    return false;
  }
  let ok = true;
  for (const f of data?.all ?? []) {
    if (f.status !== "unverified") continue;
    const { error } = await supabase.auth.mfa.unenroll({ factorId: f.id });
    if (error) {
      logAuthError("mfa-unenroll-unverified", error);
      ok = false;
    }
  }
  return ok;
}

/** "Set up two-factor sign-in" / "Add another authenticator": enrols a TOTP factor and shows its QR. */
export async function startEnrol(formData: FormData): Promise<void> {
  const { supabase } = await signedIn();
  const name = field(formData, "name").trim();
  if (nameProblem(name, NAME_MAX) || HIDDEN.test(name)) {
    return redirectWithAnswer(PAGE, { error: "mfa-name-invalid" }, settingsForms.setup);
  }
  // An unconfirmed factor left in the way would make the new one fail on its name, or leave a secret behind.
  if (!(await dropUnverified(supabase))) return redirectWithAnswer(PAGE, { error: GENERIC_ERROR }, settingsForms.setup);
  const { data, error } = await supabase.auth.mfa.enroll({ factorType: "totp", friendlyName: name });
  if (error) {
    logAuthError("mfa-enroll", error);
    const code = error.code === "mfa_factor_name_conflict" ? "mfa-name-taken" : authErrorCode(error);
    return redirectWithAnswer(PAGE, { error: code }, settingsForms.setup);
  }
  const pending = encodePending(data.id, data.totp.secret, data.totp.qr_code);
  if (!pending) {
    // The QR is in a shape this app can't draw: drop the factor rather than show a secret with no code.
    console.warn("mfa enrol: the QR code from Supabase Auth is not in the expected shape");
    const dropped = await supabase.auth.mfa.unenroll({ factorId: data.id });
    if (dropped.error) logAuthError("mfa-unenroll-unreadable", dropped.error);
    return redirectWithAnswer(PAGE, { error: GENERIC_ERROR }, settingsForms.setup);
  }
  await setPendingCookie(pending);
  redirect(PAGE);
}

/** "Turn on": a right code from the authenticator being set up confirms the factor; the session is AAL2. */
export async function confirmEnrol(formData: FormData): Promise<void> {
  const { supabase, uid } = await signedIn();
  const pending = decodePending((await cookies()).get(enrolCookieName(isHttps(await headers())))?.value);
  if (!pending) return redirectWithAnswer(PAGE, { error: "mfa-enrol-expired" }, settingsForms.setup);
  const checked = await checkMfaCode(supabase, uid, pending.id, field(formData, "code").trim(), logAuthError);
  // A wrong code keeps the factor and the cookie: the page shows the same QR and secret again.
  if (!checked.ok) return redirectWithAnswer(PAGE, { error: checked.error }, settingsForms.confirm);
  await setPendingCookie(null);
  redirectWithAnswer(PAGE, { notice: "mfa-enabled" });
}

/** "Cancel" on a set-up in progress: drops the unconfirmed factor. */
export async function cancelEnrol(): Promise<void> {
  const { supabase } = await signedIn();
  const dropped = await dropUnverified(supabase);
  await setPendingCookie(null);
  if (!dropped) return redirectWithAnswer(PAGE, { error: GENERIC_ERROR }, settingsForms.setup);
  redirect(PAGE);
}

/**
 * "Remove" on one authenticator. A right code of that factor comes first, whatever the session's
 * level: the session is at AAL2 for anyone with a factor (the proxy), so the code is the re-check
 * (spec #104 D6), and Supabase refuses an unenroll below AAL2 anyway (measured, U4). Afterwards the
 * session is refreshed, so that its aal claim drops to aal1 at once when no factor is left (ADR 0050
 * decision 6).
 */
export async function removeFactor(formData: FormData): Promise<void> {
  const { supabase, uid } = await signedIn();
  const factorId = field(formData, "factor");
  const form = isUuid(factorId) ? settingsForms.factor(factorId) : undefined;
  // Only a confirmed factor of this user: the code check would otherwise confirm an unverified one.
  const { data } = await supabase.auth.mfa.listFactors();
  if (!form || !data?.totp.some((f) => f.id === factorId)) return redirectWithAnswer(PAGE, { error: "mfa-code-wrong" }, form);
  const checked = await checkMfaCode(supabase, uid, factorId, field(formData, "code").trim(), logAuthError);
  if (!checked.ok) return redirectWithAnswer(PAGE, { error: checked.error }, form);
  const { error } = await supabase.auth.mfa.unenroll({ factorId });
  if (error) {
    logAuthError("mfa-unenroll", error);
    return redirectWithAnswer(PAGE, { error: GENERIC_ERROR }, form);
  }
  const refreshed = await supabase.auth.refreshSession();
  if (refreshed.error) logAuthError("mfa-refresh", refreshed.error);
  redirectWithAnswer(PAGE, { notice: "mfa-factor-removed" });
}
