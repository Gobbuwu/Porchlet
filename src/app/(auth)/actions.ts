"use server";

import { randomBytes } from "node:crypto";
import { isAuthSessionMissingError } from "@supabase/supabase-js";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { endSession } from "@/lib/auth/end-session";
import { mfaUrl, redirectToProtected, secondFactorStep } from "@/lib/auth/aal";
import { authErrorCode, GENERIC_ERROR, type MessageCode, TOO_MANY_ATTEMPTS } from "@/lib/auth/messages";
import { flagMatchesSession, readPasswordChangeFlag, writePasswordChangeFlag } from "@/lib/auth/password-change-flag";
import { contextWords, loginNeedsPasswordChange, newPasswordProblem } from "@/lib/auth/password-check";
import { checkMfaCode } from "@/lib/auth/mfa-code";
import { setPendingCookie } from "@/lib/auth/mfa-enrol";
import { releaseLimits, type Rule, RULES, takeLimits } from "@/lib/auth/rate-limit";
import { visitorIp } from "@/lib/visitor-ip";
import { safeNext } from "@/lib/auth/redirect";
import { startedFromEmailedLink } from "@/lib/auth/session";
import { answer, field, type FormAnswer, redirectWithAnswer } from "@/lib/form-answer";
import { dbErrorCode } from "@/lib/db-errors";
import { tokenFromInviteLink } from "@/lib/invites";
import { securityLog } from "@/lib/security-log";
import { isHttps } from "@/lib/http";
import { createClient } from "@/lib/supabase/server";

// Auth runs here, on the server, so the session cookie can be HttpOnly (ADR 0014).
// Next.js checks that each Server Action POST comes from this site's Origin
// (node_modules/next/dist/docs/01-app/02-guides/data-security.md).

// Counts this attempt against Porchlet's per-visitor limits (ADR 0015, 0022). Returns a message
// code for the form when the visitor is over a limit or the limiter can't answer; otherwise the
// ids of the hits taken, which a login gives back when the password proves right.
async function takeAttempt(
  supabase: Awaited<ReturnType<typeof createClient>>,
  rules: readonly Rule[],
  { pointToSetup = false } = {},
): Promise<{ error: MessageCode } | { hits: number[] }> {
  const result = await takeLimits(supabase, await visitorIp(await headers()), rules);
  if (result.status === "limited") return { error: TOO_MANY_ATTEMPTS };
  if (result.status === "unavailable") {
    // A fresh instance has no stored rate-limit key yet, so every limiter call is refused until the
    // operator has run /setup. Say so, rather than "Something went wrong" (M5 #190).
    if (pointToSetup && result.keyRefused) {
      const { data } = await supabase.rpc("setup_locked");
      if (data === false) return { error: "setup-not-complete" };
    }
    return { error: GENERIC_ERROR };
  }
  return { hits: result.hits };
}

// Sets or clears the flag that sends this browser's app pages to /reset (ADR 0021).
async function requirePasswordChange(sessionId: string | null) {
  writePasswordChangeFlag(await cookies(), isHttps(await headers()), sessionId);
}

// The session id (the session_id claim) of an access token Supabase Auth just issued to this
// server. Not a verification: the token came straight from Supabase over the server's own call.
function sessionIdOf(accessToken: string): string | null {
  try {
    const claims = JSON.parse(Buffer.from(accessToken.split(".")[1] ?? "", "base64url").toString("utf8"));
    return typeof claims.session_id === "string" && claims.session_id ? claims.session_id : null;
  } catch {
    return null;
  }
}

// Flags the session that `accessToken` belongs to. Without a session id the flag couldn't be
// matched, so it fails closed: the session is ended and false returned.
async function flagSession(supabase: Awaited<ReturnType<typeof createClient>>, accessToken: string | undefined) {
  const sessionId = sessionIdOf(accessToken ?? "");
  if (!sessionId) {
    await endSession(supabase);
    return false;
  }
  await requirePasswordChange(sessionId);
  return true;
}

function logAuthError(action: string, error: { status?: number; code?: string }) {
  // Status and code only: never the email or the password.
  console.warn(`auth ${action} failed: status=${error.status} code=${error.code}`);
}

export async function signUp(_state: FormAnswer, formData: FormData): Promise<FormAnswer> {
  const email = field(formData, "email").trim();
  const supabase = await createClient();
  const taken = await takeAttempt(supabase, RULES.signUp, { pointToSetup: true });
  if ("error" in taken) {
    securityLog("sign-up", "failure", { reason: taken.error, email });
    return answer("/signup", { error: taken.error, email });
  }
  // Sign-up asks only for the email (ADR 0027). Supabase Auth needs a password to create the
  // account, so it gets a random one that nobody knows; confirming the address drops it (migration
  // 20261125060000), and the person chooses their password after the confirm link.
  const password = randomBytes(32).toString("base64url");
  const { error } = await supabase.auth.signUp({ email, password });
  // Same answer whether or not the email already has an account. Supabase Auth itself answers
  // 422 user_already_exists for a confirmed address (measured, ADR 0014), so the page hides it.
  if (error && error.code !== "user_already_exists") {
    logAuthError("signup", error);
    securityLog("sign-up", "failure", { reason: authErrorCode(error), email });
    return answer("/signup", { error: authErrorCode(error), email });
  }
  if (error) securityLog("sign-up", "failure", { reason: "account-exists", email });
  else securityLog("sign-up", "success", { email });
  return answer("/signup", { notice: "signup-sent" });
}

export async function logIn(_state: FormAnswer, formData: FormData): Promise<FormAnswer> {
  const email = field(formData, "email").trim();
  const next = safeNext(field(formData, "next"));
  const page = `/login?${new URLSearchParams({ next })}`;
  const supabase = await createClient();
  // Only failures count, so people who share an IP (an office, a campus) can all still log in. The
  // attempt takes its slot first and gives it back on success (ADR 0022): counting only after
  // Supabase answered let parallel guesses all pass the check.
  const taken = await takeAttempt(supabase, RULES.loginFailures(email));
  if ("error" in taken) {
    securityLog("sign-in", "failure", { reason: taken.error, email });
    return answer(page, { error: taken.error, email });
  }
  const password = field(formData, "password");
  const { data, error } = await supabase.auth.signInWithPassword({ email, password });
  if (error) {
    logAuthError("login", error);
    securityLog("sign-in", "failure", { reason: authErrorCode(error), email });
    // A 429 means Supabase refused before checking the password, so it wasn't a guess.
    if (error.status === 429) await releaseLimits(supabase, taken.hits);
    return answer(page, { error: authErrorCode(error), email });
  }
  securityLog("sign-in", "success", { user: data.user.id, email });
  // The person is waiting at the door, and these don't depend on each other (#352). All of them wait
  // for the password to have proved right:
  // - The attempt's slot is given back (ADR 0022).
  // - A user with a verified factor goes to the code page first, ahead of any password change: a
  //   redirect from a Server Action renders its target without the proxy, and verifyMfa forwards a
  //   flagged session to /reset after the code. An unknown level counts as "required" (fail closed).
  // - The new-password check runs again at every login (ADR 0021). It catches passwords set by calling
  //   Supabase Auth directly, set before ADR 0019, or breached since. A flagged session can't use the
  //   app until the password is changed.
  const [step, mustChange] = await Promise.all([
    secondFactorStep(supabase, data.session?.access_token),
    loginNeedsPasswordChange(password),
    releaseLimits(supabase, taken.hits),
  ]);
  if (mustChange) {
    if (!(await flagSession(supabase, data.session?.access_token))) return answer(page, { error: GENERIC_ERROR, email });
    if (step !== "none") redirect(mfaUrl(next));
    redirectWithAnswer("/reset", { error: "password-change-required" });
  }
  await requirePasswordChange(null);
  redirect(step === "none" ? next : mfaUrl(next));
}

// The second step of sign-in (ADR 0050): challenge and verify the chosen factor with the user's own
// session, which the right code raises to AAL2. Wrong codes are limited per account (RULES.mfaFailures):
// the attempt takes its slot before Supabase checks the code and gives it back when the code is
// right (ADR 0022), so over the limit even the right code is refused.
export async function verifyMfa(formData: FormData): Promise<void> {
  const next = safeNext(field(formData, "next"));
  const page = `/mfa?${new URLSearchParams({ next })}`;
  const supabase = await createClient();
  const claims = (await supabase.auth.getClaims()).data?.claims;
  if (!claims?.sub) redirect(`/login?${new URLSearchParams({ next: page })}`);
  const checked = await checkMfaCode(supabase, claims.sub, field(formData, "factor"), field(formData, "code").trim(), logAuthError);
  if (!checked.ok) return redirectWithAnswer(page, { error: checked.error });
  // A redirect from a Server Action renders its target without the proxy, so a session that must
  // change its password first (a reset link's, U2, or ADR 0021's) is sent to /reset here.
  const now = (await supabase.auth.getClaims()).data?.claims;
  const flag = readPasswordChangeFlag(await cookies(), isHttps(await headers()));
  if (now && flagMatchesSession(flag, now.session_id)) {
    redirectWithAnswer("/reset", { error: startedFromEmailedLink(now.amr) ? "new-password-required" : "password-change-required" });
  }
  redirect(next);
}

export async function requestReset(_state: FormAnswer, formData: FormData): Promise<FormAnswer> {
  const email = field(formData, "email").trim();
  const supabase = await createClient();
  const taken = await takeAttempt(supabase, RULES.reset);
  if ("error" in taken) {
    securityLog("password-reset-request", "failure", { reason: taken.error, email });
    return answer("/forgot", { error: taken.error, email });
  }
  const { error } = await supabase.auth.resetPasswordForEmail(email);
  if (error) {
    logAuthError("reset-request", error);
    securityLog("password-reset-request", "failure", { reason: authErrorCode(error), email });
    return answer("/forgot", { error: authErrorCode(error), email });
  }
  securityLog("password-reset-request", "success", { email });
  return answer("/forgot", { notice: "reset-sent", email });
}

export async function setNewPassword(_state: FormAnswer, formData: FormData): Promise<FormAnswer> {
  const supabase = await createClient();
  const claims = (await supabase.auth.getClaims()).data?.claims;
  const refuse = (error: MessageCode) => {
    securityLog("password-change", "failure", { reason: error, user: claims?.sub });
    return answer("/reset", { error });
  };
  const taken = await takeAttempt(supabase, RULES.newPassword);
  if ("error" in taken) return refuse(taken.error);
  const password = field(formData, "password");
  const email = typeof claims?.email === "string" ? claims.email : "";
  const problem = await newPasswordProblem(password, fetch, contextWords(email));
  if (problem) return refuse(problem);
  // Supabase Auth asks a password session for its current password (require_current_password,
  // ADR 0023); it decides from the session, so a post without the field gets
  // current_password_required. Read from the live session rather than the form, which may have been
  // rendered for an earlier one; with no session, the form's field says which kind it was.
  const passwordSession = claims ? !startedFromEmailedLink(claims.amr) : formData.has("current_password");
  const { error } = await supabase.auth.updateUser(
    passwordSession ? { password, current_password: field(formData, "current_password") } : { password },
  );
  if (error) {
    logAuthError("reset-update", error);
    // A password session of a user with a verified factor is below the AAL2 that Supabase Auth asks
    // for a password change (401 insufficient_aal, measured): the session is fine, so it stays, and
    // the answer points to the code page.
    if (error.code === "insufficient_aal") return refuse("password-needs-code");
    // auth-js answers AuthSessionMissingError (400, no code) when Supabase Auth no longer knows the
    // session, for example after it was ended server-side while its access token was still valid
    // (measured, ADR 0023). That token would keep the visitor "signed in" here until it expires, so
    // the session is ended locally too, and logging in again works at once.
    if (
      isAuthSessionMissingError(error) ||
      error.status === 401 ||
      error.code === "session_not_found" ||
      error.code === "no_authorization"
    ) {
      await endSession(supabase);
      return refuse(passwordSession ? "session-ended" : "reset-expired");
    }
    const code = authErrorCode(error);
    // A form rendered for an emailed-link session has no current-password field; reload the page
    // so this session gets one.
    if (code === "current-password-required" && !formData.has("current_password")) {
      securityLog("password-change", "failure", { reason: code, user: claims?.sub });
      redirectWithAnswer("/reset", { error: "current-password-required" });
    }
    // This page has no email field, so Supabase's validation_failed can't be about an email.
    return refuse(code === "invalid-email" ? GENERIC_ERROR : code);
  }
  securityLog("password-change", "success", { user: claims?.sub });
  // Supabase Auth ends the account's other sessions on a password change (ASVS 5.0.0 7.4.3;
  // LogoutAllExceptMe in its models/user.go). Their access tokens can't be refreshed and
  // do nothing from then on (ADR 0069). E2E: "a password reset ends ... other sessions".
  await requirePasswordChange(null);
  return redirectToProtected(supabase, "/w", { notice: "password-changed" });
}

// Email links land on /auth/confirm, which shows a button that posts here. Verifying on POST
// rather than on GET means mail scanners that open links can't use up the one-time token.
export async function confirmEmailLink(_state: FormAnswer, formData: FormData): Promise<FormAnswer> {
  const type = field(formData, "type");
  const tokenHash = field(formData, "token_hash");
  const inviteParam = field(formData, "invite");
  // Back to the same link, so a visitor who was rate limited can press the button again.
  const page = `/auth/confirm?${new URLSearchParams({ token_hash: tokenHash, type, ...(type === "invite" ? { invite: inviteParam } : {}) })}`;
  if ((type !== "email" && type !== "recovery" && type !== "invite") || !tokenHash) {
    return answer(page, { error: "link-invalid" });
  }
  // An invite email's link (ADR 0024): only the token is taken from the Porchlet link inside it.
  const inviteToken = type === "invite" ? tokenFromInviteLink(inviteParam) : null;
  if (type === "invite" && !inviteToken) return answer(page, { error: "link-invalid" });
  const supabase = await createClient();
  const taken = await takeAttempt(supabase, RULES.verify);
  if ("error" in taken) {
    securityLog("email-link", "failure", { reason: taken.error });
    return answer(page, { error: taken.error });
  }
  // An emailed link starts a new session; if this browser's current session is flagged by the login
  // check, the new one is flagged too, so a link is no way around the change (ADR 0021). As in the
  // proxy, the flag counts only while it holds the current session's id, and it is carried only to
  // a session of the same user: another account's link in this browser has nothing to change.
  const flag = readPasswordChangeFlag(await cookies(), isHttps(await headers()));
  const claims = flag ? (await supabase.auth.getClaims()).data?.claims : undefined;
  const flaggedUser = flagMatchesSession(flag, claims?.session_id) ? claims?.sub : undefined;
  const { data, error } = await supabase.auth.verifyOtp({ type, token_hash: tokenHash });
  if (error) {
    logAuthError(`verify-${type}`, error);
    securityLog("email-link", "failure", { reason: error.status === 429 ? authErrorCode(error) : "link-used" });
    if (error.status === 429) return answer(page, { error: authErrorCode(error) });
    // The sign-in part of an invite link lasts only otp_expiry (10 minutes in config.toml, 1 hour
    // by default on hosted; the invitation lasts 7 days), and stops working once the address is
    // confirmed some other way, such as the person's own sign-up (measured, ADR 0024). The
    // invitation itself may still be open, so the person can join from a session of that address.
    // Sent straight to the right page: a page's own redirect while it renders a Server Action's
    // redirect target shows the new page but leaves the old URL (measured, E2E).
    if (inviteToken) {
      const invitePage = `/invite?${new URLSearchParams({ token: inviteToken })}`;
      const signedIn = !!(await supabase.auth.getClaims()).data?.claims?.sub;
      const outcome = { error: "invite-email-link-used" } as const;
      if (signedIn) return redirectToProtected(supabase, invitePage, outcome);
      redirectWithAnswer(`/login?${new URLSearchParams({ next: invitePage })}`, outcome);
    }
    return answer(page, { error: "link-used" });
  }
  securityLog("email-link", "success", { user: data.user?.id });
  if (inviteToken) {
    // The invited person's account is new and has no password they know, so this session must
    // choose one before it can use the app, as a reset link's must (ADR 0023). It joins first, in
    // this POST, so nothing depends on carrying the token through the password page.
    const { error: acceptError } = await supabase.rpc("accept_invitation", { p_token: inviteToken });
    const acceptCode = acceptError ? dbErrorCode(acceptError) : undefined;
    if (acceptError && !acceptCode) console.warn(`invite accept failed: code=${acceptError.code}`);
    if (acceptError) {
      securityLog("workspace-action", "failure", { reason: acceptCode ?? "invite-not-joined", action: "invite accept", user: data.user?.id });
    }
    if (!(await flagSession(supabase, data.session?.access_token))) return answer(page, { error: "link-used" });
    // The reason the database gave, or a general one; the account works either way.
    redirectWithAnswer("/reset", acceptError ? { error: acceptCode ?? "invite-not-joined" } : { notice: "invite-joined" });
  }
  // Every other emailed link's session must set a password before it can open the app:
  // - A reset link's session exists to set a new password, and Supabase Auth lets it do so without
  //   the current one (ADR 0023): otherwise the link would be a way into the app that leaves the old
  //   password in place.
  // - Confirming an address drops any password the account had (ADR 0027): one stored by a sign-up
  //   was never proven to be the owner's. So the confirmed account has no password until this
  //   session sets one. A type=email link to an account that is already confirmed (Supabase's own
  //   magic-link email, which Porchlet never sends) is treated the same way.
  // If the new session can't be flagged it has been ended, and the link is used up. A confirmation
  // link has confirmed the address by then, and the account has no password, so the person is sent
  // to "Forgot your password?" rather than told to ask for a new link.
  if (!(await flagSession(supabase, data.session?.access_token))) {
    return answer(page, { error: type === "email" ? "confirmed-use-forgot" : "link-used" });
  }
  // A redirect from a Server Action renders its target in the same response, without the proxy
  // (measured: a flagged session's sign-in link showed /w), so the session is sent to /reset here
  // rather than left to the proxy. A session flagged by the login check before this link keeps its
  // reason (ADR 0021).
  if (type === "recovery") redirect("/reset");
  redirectWithAnswer(
    "/reset",
    flaggedUser && flaggedUser === data.user?.id ? { error: "new-password-required" } : { notice: "email-confirmed" },
  );
}

export async function logOut(): Promise<void> {
  const supabase = await createClient();
  const user = (await supabase.auth.getClaims()).data?.claims?.sub;
  await endSession(supabase);
  securityLog("sign-out", "success", { user });
  // A set-up in progress on /settings holds a secret: it doesn't outlive the session.
  await setPendingCookie(null);
  redirect("/auth/signed-out");
}
