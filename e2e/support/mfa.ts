import { expect, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { randomIp } from "./test";
import { totpCode } from "./totp";
import { readSession, recordIdentityCheck, supabaseEnv } from "./clients";
import { fillLogin, signUpAndConfirm } from "./users";

// Helpers for the tests of two-factor sign-in (ADR 0050) that need a user other than the E2E
// admin (whose one factor globalSetup enrols, e2e/support/admin-mfa.ts). A user is made through
// the app's own sign-up, then enrolled by calling Supabase Auth directly, so a test of /mfa does
// not depend on /settings.

/**
 * One authenticator app: a factor's secret and the codes handed out so far. Supabase Auth takes a
 * code from the step before or after the current one (30-second steps, 1 step of skew), and may
 * refuse a code it has already accepted (ticket #111, U6) or one older than the last it accepted.
 * So `next()` hands out the codes of the previous, the current and the next step, in that order,
 * each once: three codes per authenticator per test, the first of which enrolment uses up.
 * Unverified until a run on the local stack: the skew of 1.
 */
const STEP_MS = 30_000;
const EDGE_MS = 8_000;

export class Authenticator {
  private handedOut = 0;
  constructor(
    readonly factorId: string,
    readonly secret: string,
    readonly name: string,
  ) {}

  /** A right code that this authenticator has not handed out before. */
  next(): string {
    const offsets = [-30, 0, 30];
    if (this.handedOut >= offsets.length) throw new Error("an authenticator has three codes a test can use");
    // The previous step's code stops working when the current step ends. Handed out in the last
    // seconds of a step, it can expire before Supabase checks it (a Firefox run on PR #168 was
    // refused that way), so wait for the next step to start first. The other two codes stay good
    // for at least a whole step.
    if (this.handedOut === 0) {
      const left = STEP_MS - (Date.now() % STEP_MS);
      if (left < EDGE_MS) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, left + 50);
    }
    return totpCode(this.secret, Math.floor(Date.now() / 1000) + offsets[this.handedOut++]);
  }

  /** A 6-digit code that is wrong now: it matches none of the codes for the steps Supabase accepts. */
  wrong(n = 0): string {
    const now = Math.floor(Date.now() / 1000);
    const right = new Set([-30, 0, 30].map((o) => totpCode(this.secret, now + o)));
    for (let i = n; ; i++) {
      const code = String(100000 + (i % 900000));
      if (!right.has(code)) return code;
    }
  }
}

type Tokens = { access_token: string; refresh_token: string };

async function authPost<T>(path: string, token: string | undefined, body: unknown): Promise<T> {
  const { url, key } = supabaseEnv();
  const res = await fetch(`${url}/auth/v1/${path}`, {
    method: "POST",
    headers: { apikey: key, "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  expect(res.status, `${path}: ${text}`).toBe(200);
  return JSON.parse(text) as T;
}

/** The `aal` claim of the access token. */
export function aalOfToken(accessToken: string): string | undefined {
  return (JSON.parse(Buffer.from(accessToken.split(".")[1], "base64url").toString("utf8")) as { aal?: string }).aal;
}

/** The `aal` claim of the session in the browser's cookies (what the app's server last stored). */
export async function aalOf(context: BrowserContext): Promise<string | undefined> {
  return aalOfToken((await readSession(context)).access_token);
}

/**
 * Enrols a TOTP factor for a user by calling Supabase Auth directly. A user who already has a
 * verified factor must pass `existing`: Supabase Auth refuses a new factor below AAL2.
 */
export async function enrolFactor(user: { email: string; password: string }, name: string, existing?: Authenticator) {
  let { access_token } = await authPost<Tokens>("token?grant_type=password", undefined, user);
  if (existing) {
    const challenge = await authPost<{ id: string }>(`factors/${existing.factorId}/challenge`, access_token, {});
    ({ access_token } = await authPost<Tokens>(`factors/${existing.factorId}/verify`, access_token, {
      challenge_id: challenge.id,
      code: existing.next(),
    }));
  }
  await recordIdentityCheck(access_token!);
  const made = await authPost<{ id: string; totp: { secret: string } }>("factors", access_token, {
    factor_type: "totp",
    friendly_name: name,
  });
  const auth = new Authenticator(made.id, made.totp.secret, name);
  const challenge = await authPost<{ id: string }>(`factors/${made.id}/challenge`, access_token, {});
  await authPost<Tokens>(`factors/${made.id}/verify`, access_token, { challenge_id: challenge.id, code: auth.next() });
  return auth;
}

/**
 * A confirmed user with no factor, signed up through the app in a throwaway browser, so that no
 * session of theirs is left behind to be ended by a later enrolment.
 */
export async function confirmedUser(browser: Browser, tag: string) {
  const context = await browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": randomIp() } });
  try {
    return await signUpAndConfirm(await context.newPage(), tag);
  } finally {
    await context.close();
  }
}

/**
 * A confirmed user with one verified TOTP factor. The enrolment used the factor's first code, so a
 * test has two more `factor.next()` codes (the current and the next step's).
 */
export async function enrolledUser(browser: Browser, tag: string, factorName = "Phone") {
  const user = await confirmedUser(browser, tag);
  return { ...user, factor: await enrolFactor(user, factorName) };
}

/** Password login that ends on the challenge page (the user has a factor, the session is AAL1). */
export async function logInToChallenge(page: Page, user: { email: string; password: string }) {
  await page.goto("/login");
  await fillLogin(page, user.email, user.password);
  await expect(page).toHaveURL((url) => url.pathname === "/mfa");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Two-factor sign-in");
}

/** Types the code into the challenge form and presses Verify. */
export async function submitCode(page: Page, code: string) {
  await page.getByLabel("Code from your authenticator app").fill(code);
  await page.getByRole("button", { name: "Verify" }).click();
}
