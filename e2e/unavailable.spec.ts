import { supabaseEnv } from "@e2e/support/clients";
import { expect, test } from "@e2e/support/test";
import { startUnavailableApp, type UnavailableApp } from "@e2e/support/unavailable-app";
import { signUpAndConfirm } from "@e2e/support/users";

// Locked test (ADR 0049) for issue #151, spec #147 US10 and D11, ADR 0058 decision 1: when a page's
// Supabase call fails with a network error, the page is a fixed "unavailable" page with status 503
// and `Retry-After: 300`, and nothing about the cause reaches the browser. The failing app is a
// second server whose Supabase URL is a closed port (e2e/support/unavailable-app.ts); a signed-in
// visitor's session cookie (the browser keeps it across ports on 127.0.0.1) makes the page and
// the proxy call Supabase, which a visitor with no session never does.

const TEXT = "This service is unavailable right now. Try again in a few minutes.";

let app: UnavailableApp;
test.beforeAll(async () => {
  test.setTimeout(90_000);
  app = await startUnavailableApp();
});
test.afterAll(async () => {
  await app?.stop();
});

test("a signed-in visitor gets the fixed 503 page with Retry-After 300 when Supabase is down", async ({ page }) => {
  await signUpAndConfirm(page, "unavail");
  // Control: the stack is up for the normal server, so this is no outage page.
  const up = await page.goto("/w");
  expect(up?.status()).toBe(200);
  expect(up?.headers()["retry-after"]).toBeUndefined();

  for (const path of ["/w", "/settings"]) {
    const response = await page.goto(`${app.url}${path}`);
    expect(response?.status(), path).toBe(503);
    expect(response?.headers()["retry-after"], path).toBe("300");
    await expect(page.getByText(TEXT), path).toBeVisible();
    await expect(page, "no redirect to login").toHaveURL(`${app.url}${path}`);
  }
});

test("the 503 page and its headers carry no Supabase URL and no error detail", async ({ page }) => {
  await signUpAndConfirm(page, "unavail-leak");
  const response = await page.goto(`${app.url}/w`);
  expect(response?.status()).toBe(503);
  const live = new URL(supabaseEnv().url);
  const everything = [
    await response!.text(),
    JSON.stringify(response!.headers()),
    await page.content(),
  ].join("\n");
  for (const secret of [live.host, "127.0.0.1:1", "ECONNREFUSED", "fetch failed", "TypeError", "supabase.co"]) {
    expect(everything.toLowerCase(), `contains ${secret}`).not.toContain(secret.toLowerCase());
  }
  // The page is the fixed text and nothing a visitor could use: no form, no alert with a reason.
  await expect(page.locator("main form")).toHaveCount(0);
});
