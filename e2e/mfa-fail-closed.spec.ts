import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer as createNetServer } from "node:net";
import type { Page } from "@playwright/test";
import { aalOf, confirmedUser, enrolledUser, logInToChallenge, submitCode } from "./support/mfa";
import { recordIdentityCheck, supabaseEnv } from "./support/clients";
import { expect, test } from "./support/test";
import { alertIn, fillLogin } from "./support/users";

// Ticket #154 (spec #147: US12; ADR 0053): the second-factor page /mfa fails closed. CHARACTERIZATION
// test (docs/process.md, "Tests for behaviour that already exists"): the behaviour was built in M4
// (#111, src/app/(auth)/mfa/page.tsx, checkMfaCode in src/lib/auth/mfa-code.ts), so these pass on
// main and live in e2e/, not e2e/locked/. They pin three things:
// - AC1: when the rate limiter can't answer (here: the app runs with a RATE_LIMIT_KEY the database
//   refuses), a right code gets the generic error and the session stays at AAL1.
// - AC2: when Supabase Auth's verify call fails, the same answer, and the code's claim is given
//   back: the same code, sent to a healthy app afterwards, is accepted.
// - AC3: with no verified factor, /mfa offers no challenge (no code field): it sends the visitor on.
//
// How a failure is forced without touching the app that the other tests share (port 3000): the
// spec starts its own `next start` of the same build on a free port, with a different environment
// (the app reads it at request time), and sends the browser there with the session cookie it got
// from the healthy app (cookies don't depend on the port). The limiter case sets a wrong
// RATE_LIMIT_KEY. The verify case sets NEXT_PUBLIC_SUPABASE_URL to a small forwarding server that
// passes every call to the local stack except the factor verify call, which it answers with a 500.
// Chromium only: the behaviour is server-side, and each browser's copy would start its own servers.
test.skip(({ browserName }) => browserName !== "chromium", "server-side behaviour: one browser is enough");

const GENERIC = "Something went wrong. Try again.";

async function freePort(): Promise<number> {
  const s = createNetServer();
  await new Promise<void>((resolve) => s.listen(0, "127.0.0.1", resolve));
  const { port } = s.address() as { port: number };
  await new Promise((resolve) => s.close(resolve));
  return port;
}

type App = { origin: string; stop: () => Promise<void> };

/** `next start` of the existing build on its own port, with `env` over the runner's environment. */
async function startApp(env: Record<string, string>): Promise<App> {
  const port = await freePort();
  const child: ChildProcess = spawn("npx", ["next", "start", "--hostname", "127.0.0.1", "--port", String(port)], {
    env: { ...process.env, ...env },
    stdio: "ignore",
    detached: true, // its own process group, so next-server goes down with it
  });
  const origin = `http://127.0.0.1:${port}`;
  const stop = async () => {
    try {
      process.kill(-child.pid!, "SIGTERM");
    } catch {
      // already gone
    }
  };
  const deadline = Date.now() + 60_000;
  for (;;) {
    try {
      if ((await fetch(`${origin}/api/health`)).ok) return { origin, stop };
    } catch {
      // not listening yet
    }
    if (Date.now() > deadline || child.exitCode !== null) {
      await stop();
      throw new Error(`the second app on ${origin} did not start`);
    }
    await new Promise((r) => setTimeout(r, 250));
  }
}

test.describe("a right code, with something that fails behind the page", () => {
  test.setTimeout(120_000);

  test("AC1: the limiter can't answer (a wrong RATE_LIMIT_KEY): generic error, session stays at AAL1", async ({ browser, page }) => {
    const user = await enrolledUser(browser, "mfa-closed-limiter");
    const broken = await startApp({ RATE_LIMIT_KEY: randomBytes(32).toString("hex") });
    try {
      await logInToChallenge(page, user);
      expect(await aalOf(page.context())).toBe("aal1");
      await page.goto(`${broken.origin}/mfa?next=/settings`);
      await submitCode(page, user.factor.next());
      await expect(alertIn(page)).toHaveText(GENERIC);
      expect(new URL(page.url()).pathname).toBe("/mfa");
      expect(await aalOf(page.context())).toBe("aal1");
      // The protected pages still ask for the code on that app.
      await page.goto(`${broken.origin}/settings`);
      await expect(page).toHaveURL((url) => url.pathname === "/mfa");
    } finally {
      await broken.stop();
    }
  });

  test("AC2: Supabase's verify call fails: generic error, AAL1, and the code's claim is given back", async ({ browser, page }) => {
    const user = await enrolledUser(browser, "mfa-closed-verify");
    const log = join(tmpdir(), `porchlet-fail-verify-${randomBytes(6).toString("hex")}.log`);
    const faulty = await startApp({
      NODE_OPTIONS: `--require ${join(process.cwd(), "e2e/support/fail-verify.cjs")}`,
      FAULT_LOG: log,
    });
    try {
      await logInToChallenge(page, user);
      const code = user.factor.next();
      await page.goto(`${faulty.origin}/mfa?next=/settings`);
      await submitCode(page, code);
      await expect(alertIn(page)).toHaveText(GENERIC);
      expect(readFileSync(log, "utf8"), "the failure came from the injected verify error").toContain("verify");
      expect(await aalOf(page.context())).toBe("aal1");

      // The claim on the code went back: the healthy app accepts the very same code.
      await page.goto("/mfa");
      await submitCode(page, code);
      await expect(page).toHaveURL((url) => url.pathname === "/w");
      expect(await aalOf(page.context())).toBe("aal2");
    } finally {
      await faulty.stop();
      rmSync(log, { force: true });
    }
  });
});

test.describe("AC3: no verified factor, no challenge", () => {
  async function expectNoChallenge(page: Page, user: { email: string; password: string }) {
    await page.goto("/login");
    await fillLogin(page, user.email, user.password);
    await expect(page).toHaveURL((url) => url.pathname === "/w");
    await page.goto("/mfa");
    await expect(page).toHaveURL((url) => url.pathname === "/w");
    await expect(page.getByLabel("Code from your authenticator app")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Verify" })).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "Two-factor sign-in" })).toHaveCount(0);
    expect(await aalOf(page.context())).toBe("aal1");
  }

  test("a user with no factor is sent on from /mfa", async ({ browser, page }) => {
    await expectNoChallenge(page, await confirmedUser(browser, "mfa-closed-none"));
  });

  test("a user whose only factor was never verified is sent on from /mfa", async ({ browser, page }) => {
    const user = await confirmedUser(browser, "mfa-closed-unverified");
    const { url, key } = supabaseEnv();
    const login = await fetch(`${url}/auth/v1/token?grant_type=password`, {
      method: "POST",
      headers: { apikey: key, "content-type": "application/json" },
      body: JSON.stringify(user),
    });
    const { access_token } = (await login.json()) as { access_token: string };
    await recordIdentityCheck(access_token);
    const made = await fetch(`${url}/auth/v1/factors`, {
      method: "POST",
      headers: { apikey: key, authorization: `Bearer ${access_token}`, "content-type": "application/json" },
      body: JSON.stringify({ factor_type: "totp", friendly_name: "Never verified" }),
    });
    expect(made.status, "enrol without verifying").toBe(200);
    await expectNoChallenge(page, user);
  });
});
