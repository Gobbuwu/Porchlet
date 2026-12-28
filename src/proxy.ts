import { createServerClient, type CookieOptions } from "@supabase/ssr";
import { isAuthSessionMissingError } from "@supabase/supabase-js";
import { NextResponse, type NextRequest } from "next/server";
import { secondFactorStep } from "@/lib/auth/aal";
import { flagMatchesSession, readPasswordChangeFlag } from "@/lib/auth/password-change-flag";
import { startedFromEmailedLink } from "@/lib/auth/session";
import { contentSecurityPolicy, DOWNLOAD_CSP, isDownloadPath, newNonce } from "@/lib/csp";
import { isHttps } from "@/lib/http";
import { answerUrl } from "@/lib/form-answer";
import { isFormPage } from "@/lib/form-pages";
import { HEALTH_PATH, isUnavailable, logUnavailable, UNAVAILABLE_PATH, unavailableResponse } from "@/lib/supabase/unavailable";
import { securityLog } from "@/lib/security-log";
import { setupLockedAtEdge } from "@/lib/setup/locked-fetch";
import { clientIp, signVisitorIp, VISITOR_IP_HEADER, visitorIp } from "@/lib/visitor-ip";
import {
  authCookieOptions,
  hardenCookie,
  isAuthCookie,
  supabaseEnv,
  supabaseFetch,
} from "@/lib/supabase/config";

// Runs before every page and route (design doc section 2, ADR 0014):
// 1. A Content-Security-Policy with a fresh nonce.
// 2. Refreshes the Supabase session cookie when the access token has expired.
// 3. Sends signed-out visitors from protected pages to /login, and signed-in ones away from
//    /login and /signup. This is for convenience only: RLS is what protects data (ADR 0004).
// 3b. Answers 404 for /setup once setup is locked (ADR 0056).
// 4. Sends a session that logged in with a common or breached password (ADR 0021), or that a
//    reset link started (ADR 0023), from protected pages to /reset until the password is changed.
//    Before that, a session at AAL1 whose user has a verified second factor goes to /mfa (ADR 0050).
//    This gates pages only: Server Actions can be posted to any path, so an action that works on
//    users' data must not rely on it (RLS decides what a session can read or change).
// 5. When Supabase can't be reached, answers with the unavailable page, status 503 and Retry-After
//    (ADR 0058), instead of treating the visitor as signed out.

const PROTECTED = ["/w", "/settings", "/invite", "/files"];
const SIGNED_OUT_ONLY = ["/login", "/signup"];

// The paths the first matcher in `config` skips, matched the same way.
const ASSET_PATH = /^\/(?:_next\/static\/|_next\/image$|favicon\.ico$)/;

const under = (path: string, prefixes: string[]) =>
  prefixes.some((p) => path === p || path.startsWith(`${p}/`));

export async function proxy(request: NextRequest) {
  const path = request.nextUrl.pathname;
  if (request.method === "POST" && !isFormPage(path)) {
    return new NextResponse(null, { status: 405, headers: { Allow: "GET, HEAD" } });
  }
  // The asset paths the first matcher skips are reached here only through the Next-Action matcher;
  // anything but a POST (refused above) gets the asset as if the proxy hadn't run.
  if (ASSET_PATH.test(path)) return NextResponse.next();
  const https = isHttps(request.headers, request.nextUrl);
  const nonce = newNonce();
  const csp = isDownloadPath(path)
    ? DOWNLOAD_CSP
    : contentSecurityPolicy(nonce, { dev: process.env.NODE_ENV === "development", https });

  // The fixed unavailable page, in place of the page asked for. Answered here, not by a Next.js
  // page behind NextResponse.rewrite: measured on `next start --hostname 127.0.0.1`, a rewrite to
  // this server's own URL was proxied as if external and failed ("Failed to proxy", socket hang up).
  const unavailable = () => unavailableResponse(nonce, csp);
  if (path === UNAVAILABLE_PATH) return unavailable();

  // Cookies and cache headers the Supabase client asks us to set (token refresh or sign-out).
  let pendingCookies: { name: string; value: string; options: CookieOptions }[] = [];
  let pendingHeaders: Record<string, string> = {};
  let signedIn = false;
  let sessionId = "";
  let emailedLinkSession = false;
  let needsSecondFactor = false;

  // Visitors without a session cookie have no session to refresh, so they cost no auth call.
  // /api/health asks Supabase itself and never needs a session: a monitor that sends cookies must
  // get its JSON answer, not the unavailable page.
  const hasSession = request.cookies.getAll().some((c) => isAuthCookie(c.name));
  if (path !== HEALTH_PATH && (hasSession || under(path, PROTECTED))) {
    const { url, key } = supabaseEnv();
    const supabase = createServerClient(url, key, {
      global: { fetch: supabaseFetch },
      cookieOptions: authCookieOptions(https),
      cookies: {
        getAll: () => request.cookies.getAll(),
        setAll(cookiesToSet, headers) {
          // Update the request too, so this render sees the refreshed session.
          for (const { name, value } of cookiesToSet) request.cookies.set(name, value);
          pendingCookies = cookiesToSet;
          pendingHeaders = headers;
        },
      },
    });
    // getClaims() checks the JWT signature (against Supabase Auth's keys), unlike getSession().
    const { data, error } = await supabase.auth.getClaims();
    // A visitor whose session can't be checked because Supabase is down isn't signed out.
    if (isUnavailable(error)) {
      logUnavailable("proxy getClaims", error);
      return unavailable();
    }
    signedIn = !!data?.claims?.sub;
    // A token outlives its session by up to an hour, so Supabase Auth is asked whether the session
    // still exists (ADR 0069). The client then drops the cookies, or /login would send the visitor back.
    if (signedIn && under(path, PROTECTED)) {
      const { error: ended } = await supabase.auth.getUser();
      if (isUnavailable(ended)) {
        logUnavailable("proxy getUser", ended);
        return unavailable();
      }
      if (isAuthSessionMissingError(ended)) signedIn = false;
      // A deleted account answers differently, and only the case above drops the cookies by itself.
      if (ended?.code === "user_not_found") {
        await supabase.auth.signOut({ scope: "local" });
        signedIn = false;
      }
    }
    sessionId = typeof data?.claims?.session_id === "string" ? data.claims.session_id : "";
    emailedLinkSession = startedFromEmailedLink(data?.claims?.amr);
    // Supabase Auth's `nextLevel` is aal2 when the user has a verified factor. It is asked of the
    // server with the access token, not read from the session cookie, which the visitor can edit:
    // a factor added on another device counts at once. This only gates pages; the database checks
    // AAL itself (ADR 0050 decision 1).
    if (signedIn && data?.claims?.aal === "aal1" && under(path, PROTECTED)) {
      // An error or a missing answer sends the session to /mfa too (fail closed), where the page
      // shows the error rather than bouncing back.
      const step = await secondFactorStep(supabase);
      if (step === "unavailable") return unavailable();
      needsSecondFactor = step !== "none";
    }
  }

  // /setup answers 404 to everyone once setup is locked, or when the lock can't be read (ADR 0056
  // decision 1). The page and its actions check again; this gives the real status.
  let setupClosed = false;
  if (path === "/setup") {
    const { url, key } = supabaseEnv();
    setupClosed = await setupLockedAtEdge(url, key);
    // The wizard's actions log their own refusals, but this one never reaches them.
    if (setupClosed && request.method === "POST") securityLog("setup", "failure", { reason: "setup-locked" });
  }

  let response: NextResponse;
  if (setupClosed) {
    // A path no page has, so Next.js answers with its ordinary not-found page and a 404. A post
    // (a rewrite would answer 405) gets a bare 404.
    const notFoundHeaders = new Headers(request.headers);
    notFoundHeaders.set("content-security-policy", csp); // so the page's scripts get the nonce
    notFoundHeaders.delete(VISITOR_IP_HEADER);
    response =
      request.method === "GET" || request.method === "HEAD"
        ? NextResponse.rewrite(new URL("/not-found", request.url), { request: { headers: notFoundHeaders } })
        : new NextResponse(null, { status: 404 });
  } else if (!signedIn && under(path, PROTECTED)) {
    const login = new URL("/login", request.url);
    login.searchParams.set("next", path + request.nextUrl.search);
    response = NextResponse.redirect(login);
  } else if (needsSecondFactor) {
    // Before the password-change redirect below: a reset link's session passes /mfa first (U2).
    const mfa = new URL("/mfa", request.url);
    mfa.searchParams.set("next", path + request.nextUrl.search);
    response = NextResponse.redirect(mfa);
  } else if (
    signedIn &&
    under(path, PROTECTED) &&
    flagMatchesSession(readPasswordChangeFlag(request.cookies, https), sessionId)
  ) {
    // A reset link's session is flagged until it saves a new password (ADR 0023); it didn't log in
    // with a password, so the login check's text would be wrong for it.
    const reason = emailedLinkSession ? "new-password-required" : "password-change-required";
    response = NextResponse.redirect(new URL(answerUrl("/reset", { error: reason }), request.url));
  } else if (signedIn && under(path, SIGNED_OUT_ONLY)) {
    response = NextResponse.redirect(new URL("/w", request.url));
  } else {
    const requestHeaders = new Headers(request.headers);
    requestHeaders.set("content-security-policy", csp);
    // The visitor IP for the rate limits, read here because hosts may add hops after the proxy
    // (ADR 0029). Kept only if an earlier run of the proxy signed it; anything else, such as a
    // value the browser sent, is replaced.
    if ((await visitorIp(request.headers)) === null) {
      const ip = clientIp(request.headers);
      const secret = process.env.RATE_LIMIT_KEY;
      if (ip === null || !secret) requestHeaders.delete(VISITOR_IP_HEADER);
      else requestHeaders.set(VISITOR_IP_HEADER, await signVisitorIp(ip, secret));
    }
    response = NextResponse.next({ request: { headers: requestHeaders } });
  }

  response.headers.set("content-security-policy", csp);
  for (const { name, value, options } of pendingCookies) {
    response.cookies.set(name, value, hardenCookie(options, https));
  }
  for (const [name, value] of Object.entries(pendingHeaders)) response.headers.set(name, value);
  return response;
}

export const config = {
  matcher: [
    // Everything except build assets and the favicon (Next.js CSP guide), each matched exactly so
    // that look-alike paths such as /favicon.icox still run the proxy. Link prefetches are
    // included: they can carry a refreshed cookie.
    "/((?!_next/static/|_next/image$|favicon\\.ico$).*)",
    // Server Actions can be posted to any path, the skipped ones too: run the proxy for every
    // action, so that it can refuse those outside FORM_PAGES (ADR 0029, decision 3).
    { source: "/:path*", has: [{ type: "header", key: "next-action" }] },
  ],
};
