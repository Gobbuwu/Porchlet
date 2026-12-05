import { appendFileSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect } from "@playwright/test";
import { totpCode } from "./totp";
import { supabaseEnv } from "./users";

// ADR 0050: owner actions need an AAL2 session, and the instance admin is the owner of every E2E
// workspace. The admin is enrolled once per run, here, through Supabase Auth's API with a code from
// totp.ts; the secret goes to .env.e2e-admin (ignored by git) so later tests, in any worker, use
// the same factor and enrol nothing more.
//
// Where the browser stands: it logs in through the app, which gives an AAL1 session. Verifying a
// code per test is not possible here: Supabase Auth allows 15 challenge-and-verify calls a minute
// per IP, and every E2E login would spend two. So the browser stays AAL1 for now, which main's
// database ignores (`aal` is not read there yet). Ticket #111 adds /mfa: then logInAsAdmin types
// the code there once per worker, saves the AAL2 session (Playwright storage state) and reuses it,
// instead of logging in again, to stay inside that limit.

const LOCK = join(tmpdir(), "porchlet-e2e-admin-mfa-lock");
const ENV_FILE = ".env.e2e-admin";

export type AdminFactor = { factorId: string; secret: string };

function readFactor(): AdminFactor | undefined {
  const env = Object.fromEntries(
    readFileSync(ENV_FILE, "utf8")
      .split("\n")
      .filter((l) => l.includes("="))
      .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1).trim()]),
  );
  return env.E2E_ADMIN_TOTP_SECRET && env.E2E_ADMIN_TOTP_FACTOR
    ? { factorId: env.E2E_ADMIN_TOTP_FACTOR, secret: env.E2E_ADMIN_TOTP_SECRET }
    : undefined;
}

async function post(path: string, token: string | undefined, body: unknown) {
  const { url, key } = supabaseEnv();
  const res = await fetch(`${url}/auth/v1/${path}`, {
    method: "POST",
    headers: { apikey: key, "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  expect(res.status, `${path}: ${text}`).toBe(200);
  return JSON.parse(text) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
}

async function enrol(admin: { email: string; password: string }): Promise<AdminFactor> {
  const { access_token } = await post("token?grant_type=password", undefined, { email: admin.email, password: admin.password });
  const factor = await post("factors", access_token, { factor_type: "totp", friendly_name: "e2e-admin" });
  const secret = factor.totp.secret as string;
  const challenge = await post(`factors/${factor.id}/challenge`, access_token, {});
  await post(`factors/${factor.id}/verify`, access_token, { challenge_id: challenge.id, code: totpCode(secret) });
  appendFileSync(ENV_FILE, `E2E_ADMIN_TOTP_FACTOR=${factor.id}\nE2E_ADMIN_TOTP_SECRET=${secret}\n`);
  return { factorId: factor.id as string, secret };
}

let cached: AdminFactor | undefined;

/** The admin's verified TOTP factor; enrols it the first time any worker asks. */
export async function adminFactor(admin: { email: string; password: string }): Promise<AdminFactor> {
  if (cached) return cached;
  const deadline = Date.now() + 60_000;
  for (;;) {
    cached = readFactor();
    if (cached) return cached;
    try {
      mkdirSync(LOCK);
      break;
    } catch {
      if (Date.now() > deadline) throw new Error(`admin MFA lock ${LOCK} held for over 60 s; remove it if stale`);
      await new Promise((r) => setTimeout(r, 200));
    }
  }
  try {
    // Another worker may have enrolled while this one waited for the lock.
    cached = readFactor() ?? (await enrol(admin));
    return cached;
  } finally {
    rmSync(LOCK, { recursive: true, force: true });
  }
}
