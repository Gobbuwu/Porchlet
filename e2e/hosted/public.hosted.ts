import { expect, test, type APIResponse } from "@playwright/test";
import { HOST_INJECTED, isLoopback } from "./support";

// What needs no account. The header values are those of next.config.ts (e2e/headers.spec.ts).

const HEADERS: Record<string, string> = {
  "x-frame-options": "DENY",
  "x-content-type-options": "nosniff",
  "referrer-policy": "same-origin",
  "permissions-policy":
    "accelerometer=(), camera=(), display-capture=(), geolocation=(), gyroscope=(), hid=(), " +
    "magnetometer=(), microphone=(), midi=(), payment=(), serial=(), usb=(), xr-spatial-tracking=()",
};

function expectSecurityHeaders(response: APIResponse, what: string) {
  const headers = response.headers();
  for (const [name, value] of Object.entries(HEADERS)) expect.soft(headers[name], `${what}: ${name}`).toBe(value);
  // Netlify replaces Porchlet's HSTS with its own on netlify.app (M2.md section 16), so the check
  // is the rule behind the value (ADR 0013): at least a year, subdomains included.
  const hsts = headers["strict-transport-security"] ?? "";
  expect.soft(Number(hsts.match(/max-age=(\d+)/)?.[1] ?? 0), `${what}: HSTS "${hsts}"`).toBeGreaterThanOrEqual(31_536_000);
  expect.soft(hsts, `${what}: HSTS`).toContain("includeSubDomains");
  expect.soft(headers["x-powered-by"], `${what}: x-powered-by`).toBeUndefined();
  expect.soft(headers["content-security-policy"] ?? "", `${what}: CSP`).toContain("frame-ancestors 'none'");
}

test("[M1-US7] pages and route handlers carry the security headers", async ({ request }) => {
  for (const [path, status] of [["/", 200], ["/login", 200], ["/api/health", 200], ["/no-such-page", 404]] as const) {
    const response = await request.get(path);
    expect(response.status(), path).toBe(status);
    expectSecurityHeaders(response, path);
  }
});

// Apart from the test above so that a host that serves static files without the app's headers
// (Netlify, M2.md section 16 "Gaps") shows as this one failure.
test("[M1-US7] build assets and the favicon carry the security headers", async ({ request }) => {
  const script = (await (await request.get("/")).text()).match(/src="(\/_next\/static\/[^"]+\.js[^"]*)"/)?.[1];
  expect(script, "a build script on /").toBeTruthy();
  for (const path of [script!, "/favicon.ico"]) {
    const response = await request.get(path);
    expect(response.status(), path).toBe(200);
    expectSecurityHeaders(response, path);
  }
});

test("[M1-US7] pages get a fresh CSP nonce on all their scripts and run without violations", async ({ page, request }) => {
  for (const path of ["/", "/login", "/signup", "/forgot", "/no-such-page"]) {
    const nonces = [];
    for (let i = 0; i < 2; i++) {
      const response = await request.get(path);
      const csp = response.headers()["content-security-policy"] ?? "";
      const nonce = csp.match(/script-src 'self' 'nonce-([A-Za-z0-9+/=]+)' 'strict-dynamic'/)?.[1];
      expect(nonce, `${path}: ${csp}`).toBeTruthy();
      expect(csp, path).not.toMatch(/unsafe-(inline|eval)/);
      for (const tag of (await response.text()).match(/<script\b[^>]*>/gi) ?? []) {
        if (!HOST_INJECTED.test(tag)) expect(tag, `${path}: script without the nonce`).toContain(`nonce="${nonce}"`);
      }
      nonces.push(nonce);
    }
    expect(nonces[0], `${path}: the nonce changes per request`).not.toBe(nonces[1]);
  }

  await page.addInitScript(() => {
    const w = window as unknown as { cspViolations: string[] };
    w.cspViolations = [];
    // The source file names who added a blocked inline style or script: blockedURI is only
    // "inline". #207 Vercel run 1 had six blocked inline styles on "/" with no source shown;
    // the host's own (HOST_INJECTED, e.g. the vercel.live preview toolbar) are left out.
    document.addEventListener("securitypolicyviolation", (e) =>
      w.cspViolations.push(`${e.violatedDirective} ${e.blockedURI} ${e.sourceFile}`),
    );
  });
  for (const path of ["/", "/login"]) {
    await page.goto(path);
    await page.waitForLoadState("load");
    // The app's own scripts ran (Next.js sets window.next).
    await page.waitForFunction(() => !!(window as unknown as { next?: unknown }).next);
    const violations = await page.evaluate(() => (window as unknown as { cspViolations: string[] }).cspViolations);
    expect(violations.filter((v) => !HOST_INJECTED.test(v)), path).toEqual([]);
  }
});

test("[M1-US6] a signed-out visitor is sent from protected pages to login", async ({ page }) => {
  for (const path of ["/w", "/settings"]) {
    await page.goto(path);
    await expect(page).toHaveURL(`/login?next=${encodeURIComponent(path)}`);
  }
});

test("[M7-US8] the front door is one sentence with two links, with and without JavaScript", async ({ browser }) => {
  for (const javaScriptEnabled of [true, false]) {
    const context = await browser.newContext({ javaScriptEnabled });
    const page = await context.newPage();
    await page.goto("/");
    const main = page.getByRole("main");
    await expect(main.getByRole("heading")).toHaveText(["Where clients see your work and say yes."]);
    await expect(main.getByRole("link")).toHaveText(["Log in", "Create an account"]);
    await page.goto("/login");
    await expect(page.getByRole("button", { name: "Log in" })).toBeVisible();
    await context.close();
  }
});

test("[AU-US5] an address that leads nowhere gets Porchlet's own page", async ({ page }) => {
  const response = await page.goto("/no-such-page");
  expect(response!.status()).toBe(404);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Page not found");
});

test("[M5-US11] /api/health answers 200 and only the status", async ({ request }) => {
  const response = await request.get("/api/health");
  expect(response.status()).toBe(200);
  expect(await response.text()).toBe('{"status":"ok"}');
  expect(response.headers()["cache-control"]).toContain("no-store");
  expect(response.headers()["set-cookie"] ?? "").not.toContain("porchlet-auth");
});

test("[M5-US6] /setup answers 404 once the instance is set up", async ({ request }) => {
  const response = await request.get("/setup");
  expect(response.status(), "hosted-check-setup.sql locks setup on the test project").toBe(404);
  const post = await request.post("/setup", { headers: { "next-action": "0".repeat(42) }, data: "[]" });
  expect(post.status(), "action POST /setup").toBe(404);
});

test("the run is against HTTPS, or a local stack", async ({ baseURL }) => {
  expect(baseURL!.startsWith("https://") || isLoopback(new URL(baseURL!))).toBe(true);
});
