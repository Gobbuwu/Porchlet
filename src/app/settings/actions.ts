"use server";

import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { redirectToProtected } from "@/lib/auth/aal";
import { passwordProblem, recordIdentityCheck } from "@/lib/auth/confirm-password";
import { endSession } from "@/lib/auth/end-session";
import { authErrorCode, GENERIC_ERROR } from "@/lib/auth/messages";
import { checkMfaCode } from "@/lib/auth/mfa-code";
import { decodePending, encodePending, enrolCookieName, setPendingCookie } from "@/lib/auth/mfa-enrol";
import { dbErrorCode } from "@/lib/db-errors";
import { field, redirectWithAnswer } from "@/lib/form-answer";
import { isHttps } from "@/lib/http";
import { securityLog } from "@/lib/security-log";
import { createClient } from "@/lib/supabase/server";
import { isUuid, nameProblem } from "@/lib/workspaces";
import { ALL_SESSIONS, NAME_MAX, settingsForms } from "./forms";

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

/** "Save display name" (issue #267): the profiles policy and text rule decide; an empty name clears it. */
export async function saveDisplayName(formData: FormData): Promise<void> {
  const { supabase, uid } = await signedIn();
  const { data, error } = await supabase
    .from("profiles")
    .update({ display_name: field(formData, "display_name").trim() })
    .eq("id", uid)
    .select("id");
  if (error || data.length === 0) {
    const code = error && dbErrorCode(error);
    if (!code) console.warn(`display name save failed: code=${error?.code ?? "no row"}`);
    // With a verified factor and no code entered yet, the policy shows no row (ADR 0050 decision 2).
    return redirectWithAnswer(PAGE, { error: code ?? (error ? GENERIC_ERROR : "mfa-required") }, settingsForms.displayName);
  }
  return redirectWithAnswer(PAGE, { notice: "display-name-saved" }, settingsForms.displayName);
}

/** "Set up two-factor sign-in" / "Add another authenticator": enrols a TOTP factor and shows its QR. */
export async function startEnrol(formData: FormData): Promise<void> {
  const { supabase } = await signedIn();
  const name = field(formData, "name").trim();
  if (nameProblem(name, NAME_MAX) || HIDDEN.test(name)) {
    return redirectWithAnswer(PAGE, { error: "mfa-name-invalid" }, settingsForms.setup);
  }
  const problem = await passwordProblem(supabase, field(formData, "current_password"), logAuthError);
  if (problem) return redirectWithAnswer(PAGE, { error: problem }, settingsForms.setup);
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
  securityLog("authenticator-add", "success", { user: uid });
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
 * (spec #104 D6), and Supabase refuses an unenroll below AAL2 anyway (measured, U4). Checking that
 * code moves the session onto this factor, so removing it always drops the session to AAL1 (ADR 0050
 * decision 6): it is refreshed at once, and with another factor left it goes to /mfa, which shows
 * the message (spec #299 D17).
 */
export async function removeFactor(formData: FormData): Promise<void> {
  const { supabase, uid } = await signedIn();
  const factorId = field(formData, "factor");
  const form = isUuid(factorId) ? settingsForms.factor(factorId) : undefined;
  // Only a confirmed factor of this user: the code check would otherwise confirm an unverified one.
  const { data } = await supabase.auth.mfa.listFactors();
  if (!form || !data?.totp.some((f) => f.id === factorId)) {
    securityLog("authenticator-remove", "failure", { user: uid, reason: "mfa-code-wrong" });
    return redirectWithAnswer(PAGE, { error: "mfa-code-wrong" }, form);
  }
  const checked = await checkMfaCode(supabase, uid, factorId, field(formData, "code").trim(), logAuthError);
  if (!checked.ok) return redirectWithAnswer(PAGE, { error: checked.error }, form);
  if (!(await recordIdentityCheck(supabase))) {
    securityLog("authenticator-remove", "failure", { user: uid, reason: GENERIC_ERROR });
    return redirectWithAnswer(PAGE, { error: GENERIC_ERROR }, form);
  }
  const { error } = await supabase.auth.mfa.unenroll({ factorId });
  if (error) {
    logAuthError("mfa-unenroll", error);
    securityLog("authenticator-remove", "failure", { user: uid, reason: GENERIC_ERROR });
    return redirectWithAnswer(PAGE, { error: GENERIC_ERROR }, form);
  }
  securityLog("authenticator-remove", "success", { user: uid });
  const refreshed = await supabase.auth.refreshSession();
  if (refreshed.error) logAuthError("mfa-refresh", refreshed.error);
  return redirectToProtected(supabase, PAGE, { notice: "mfa-factor-removed" });
}

/** "End session" (ADR 0069): one other session of the account, or all of them. */
export async function endOtherSessions(formData: FormData): Promise<void> {
  const { supabase, uid } = await signedIn();
  const form = settingsForms.sessions;
  const chosen = field(formData, "session");
  if (chosen !== ALL_SESSIONS && !isUuid(chosen)) {
    securityLog("sessions-end", "failure", { user: uid, reason: GENERIC_ERROR });
    return redirectWithAnswer(PAGE, { error: GENERIC_ERROR }, form);
  }
  const problem = await passwordProblem(supabase, field(formData, "current_password"), logAuthError);
  if (problem) return redirectWithAnswer(PAGE, { error: problem }, form);
  const { error } = await supabase.rpc("end_other_sessions", chosen === ALL_SESSIONS ? {} : { p_session_id: chosen });
  if (error) {
    console.warn(`end_other_sessions failed: code=${error.code}`);
    securityLog("sessions-end", "failure", { user: uid, reason: dbErrorCode(error) ?? GENERIC_ERROR });
    return redirectWithAnswer(PAGE, { error: dbErrorCode(error) ?? GENERIC_ERROR }, form);
  }
  securityLog("sessions-end", "success", { user: uid });
  // None ended means it had already ended: the person has what they asked for.
  redirectWithAnswer(PAGE, { notice: "sessions-ended" }, form);
}

/**
 * "Delete my account" (ADR 0052). The current password comes first (ASVS 3.7.1). Then delete_account runs with the
 * user's own session, never the secret key (ADR 0005); it refuses an owner and the instance admin,
 * and for a user with a verified factor it needs the session at AAL2, which the proxy has ensured
 * for /settings. The browser is signed out locally; the account's other sessions go with its row.
 */
export async function deleteAccount(formData: FormData): Promise<void> {
  const { supabase, uid } = await signedIn();
  const form = settingsForms.deleteAccount;
  const problem = await passwordProblem(supabase, field(formData, "current_password"), logAuthError);
  if (problem) return redirectWithAnswer(PAGE, { error: problem }, form);

  const { error: deleteError } = await supabase.rpc("delete_account");
  if (deleteError) {
    console.warn(`delete_account failed: code=${deleteError.code}`);
    securityLog("account-delete", "failure", { user: uid, reason: dbErrorCode(deleteError) ?? GENERIC_ERROR });
    return redirectWithAnswer(PAGE, { error: dbErrorCode(deleteError) ?? GENERIC_ERROR }, form);
  }
  securityLog("account-delete", "success", { user: uid });
  await endSession(supabase);
  await setPendingCookie(null);
  redirect("/auth/signed-out?account-deleted");
}
