import { startApp } from "@e2e/support/app-server";
import { literal, query } from "@e2e/support/pg-wire";
import { expect, test } from "@e2e/support/test";

// Issue #270 (ADR 0070): a post to a finished instance's /setup is answered before the wizard's own
// code runs, and is logged all the same. It locks setup for a moment, so it runs after the tests that
// need it open (playwright.config.ts).
test.skip(({ browserName }) => browserName !== "chromium", "server-side behaviour: one browser is enough");

test("a post to the setup page after setup is done is logged as refused", async ({ request }) => {
  const before = (await query("select setup_completed_at::text as at from private.instance")).rows[0].at as string | null;
  const app = await startApp();
  try {
    await query("update private.instance set setup_completed_at = now()");
    const res = await request.post(`${app.origin}/setup`, { form: { token: "sbp_typed" }, headers: { origin: app.origin } });
    expect(res.status()).toBe(404);
    await expect.poll(() => app.output()).toMatch(/"event":"setup","outcome":"failure","reason":"setup-locked"/);
    expect(app.output()).not.toContain("sbp_typed");
  } finally {
    await query(`update private.instance set setup_completed_at = ${literal(before)}::timestamptz`);
    await app.stop();
  }
});
