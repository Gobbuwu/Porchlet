import { mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServerClient } from "@supabase/ssr";
import { expect, type BrowserContext } from "@playwright/test";
import { totpCode } from "./totp";
import { recordIdentityCheck, supabaseEnv } from "./clients";

// ADR 0050: owner actions need an AAL2 session, and the instance admin is the owner of every E2E
// workspace. This file makes the admin's browser session AAL2.
//
// Enrolment: once per run, in globalSetup, kept in environment variables (nothing from Supabase
// Auth is written to a file).
//
// Upgrade: after the app's own /login the browser holds an AAL1 session in its cookies. A
// @supabase/ssr client reads those cookies from the browser context, runs challenge and verify with
// a code from totp.ts, and writes the upgraded session back to the same cookies, the way the app's
// server does. Ticket #111 adds the app's /mfa page; this helper then types the code there instead.

const COOKIE_NAME = "porchlet-auth"; // plain-HTTP name from src/lib/supabase/config.ts

type Admin = { email: string; password: string };

async function authPost(path: string, token: string | undefined, body: unknown) {
  const { url, key } = supabaseEnv();
  const res = await fetch(`${url}/auth/v1/${path}`, {
    method: "POST",
    headers: { apikey: key, "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  expect(res.status, `${path}: ${text}`).toBe(200);
  return JSON.parse(text) as { access_token?: string; id: string; totp?: { secret: string } };
}

// Enrols the admin's factor and hands it to the workers through this process's environment, which
// Playwright's workers inherit when globalSetup sets it (e2e/support/global-setup.ts). Once the
// admin has a verified factor, Supabase Auth refuses a second enrolment below AAL2, so it must be
// one enrolment per run, before any worker starts.
export async function enrolAdminFactor(admin: Admin) {
  const { access_token } = await authPost("token?grant_type=password", undefined, admin);
  await recordIdentityCheck(access_token!);
  const made = await authPost("factors", access_token, { factor_type: "totp", friendly_name: "e2e-admin" });
  const secret = made.totp!.secret;
  const challenge = await authPost(`factors/${made.id}/challenge`, access_token, {});
  await authPost(`factors/${made.id}/verify`, access_token, { challenge_id: challenge.id, code: totpCode(secret) });
  process.env.E2E_ADMIN_TOTP_FACTOR = made.id;
  process.env.E2E_ADMIN_TOTP_SECRET = secret;
}

function adminFactor() {
  const id = process.env.E2E_ADMIN_TOTP_FACTOR;
  const secret = process.env.E2E_ADMIN_TOTP_SECRET;
  if (!id || !secret) throw new Error("the admin's TOTP factor is enrolled by globalSetup (e2e/support/global-setup.ts)");
  return { id, secret };
}

/** Upgrades the browser's signed-in session to AAL2 by verifying a code from the admin's factor. */
// `origin` is the site as the browser reached it (a test may use another host name for it).
export async function upgradeToAal2(context: BrowserContext, origin: string) {
  const { id, secret } = adminFactor();
  const { url, key } = supabaseEnv();
  const client = createServerClient(url, key, {
    cookieOptions: { name: COOKIE_NAME },
    cookies: {
      getAll: async () => (await context.cookies(origin)).map((c) => ({ name: c.name, value: c.value })),
      setAll: async (cookies) => {
        for (const c of cookies) {
          if (!c.value || (c.options?.maxAge !== undefined && c.options.maxAge <= 0)) {
            await context.clearCookies({ name: c.name });
          } else {
            // Same flags the app's hardenCookie sets; maxAge is the cookie's lifetime in seconds.
            await context.addCookies([
              {
                name: c.name,
                value: c.value,
                url: origin,
                httpOnly: true,
                sameSite: "Lax",
                expires: c.options?.maxAge ? Math.floor(Date.now() / 1000) + c.options.maxAge : -1,
              },
            ]);
          }
        }
      },
    },
    auth: { autoRefreshToken: false, detectSessionInUrl: false },
  });
  // Supabase Auth rewrites all of the user's sessions while verifying, and parallel workers log the
  // same admin in at the same time: Postgres sometimes aborts one of them with a deadlock
  // (SQLSTATE 40P01, measured in a full run), which Auth reports as a retryable error and rolls
  // back. A new challenge and code then verify.
  let verified;
  for (let attempt = 1; ; attempt++) {
    const challenge = await client.auth.mfa.challenge({ factorId: id });
    expect(challenge.error, "mfa challenge").toBeNull();
    verified = await client.auth.mfa.verify({ factorId: id, challengeId: challenge.data!.id, code: totpCode(secret) });
    if (!verified.error || attempt === 4 || verified.error.name !== "AuthRetryableFetchError") break;
  }
  expect(verified.error, "mfa verify").toBeNull();
  const claims = JSON.parse(Buffer.from(verified.data!.access_token.split(".")[1], "base64url").toString("utf8")) as { aal?: string };
  expect(claims.aal, "the verified session's aal claim").toBe("aal2");
}

// Supabase Auth ends an AAL1 session of the admin while another session of the same user is being
// verified (measured: a worker's challenge or verify answered 403 session_not_found, "Session from
// session_id claim in JWT does not exist", when other workers logged the admin in at the same
// time). So a worker holds this lock from the app login until its verify is done, and no AAL1
// session of the admin exists while another is verified. A lock directory, as in
// e2e/store-failure.spec.ts; it holds nothing from Auth.
const LOCK = join(tmpdir(), "porchlet-e2e-admin-login-lock");

export async function withAdminLoginLock<T>(fn: () => Promise<T>): Promise<T> {
  const deadline = Date.now() + 120_000;
  for (;;) {
    try {
      mkdirSync(LOCK);
      break;
    } catch {
      if (Date.now() > deadline) throw new Error(`admin login lock ${LOCK} held for over 120 s; remove it if stale`);
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  try {
    return await fn();
  } finally {
    rmSync(LOCK, { recursive: true, force: true });
  }
}
