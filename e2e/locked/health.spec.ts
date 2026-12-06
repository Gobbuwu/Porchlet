import { expect, test } from "@e2e/support/test";
import { startUnavailableApp, type UnavailableApp } from "@e2e/support/unavailable-app";

// Locked test (ADR 0049) for issue #151, spec #147 US11 and D12, ADR 0058 decision 2, threat T11
// (the health URL reveals nothing): GET /api/health answers exactly {"status":"ok"} with 200 when
// the app reaches its database, and exactly {"status":"unavailable"} with 503 when it doesn't,
// both with `Cache-Control: no-store`, no cookie and nothing else in the body. The "down" case
// uses a second app server whose Supabase URL is a closed port (e2e/support/unavailable-app.ts).
// Not rate limited by Porchlet: a burst from one visitor all answers 200.

test("with the stack up, /api/health answers 200 and exactly {\"status\":\"ok\"}", async ({ request }) => {
  const response = await request.get("/api/health");
  expect(response.status()).toBe(200);
  expect(await response.text()).toBe('{"status":"ok"}');
  expect(response.headers()["cache-control"]).toBe("no-store");
  expect(response.headers()["content-type"]).toMatch(/^application\/json/);
  expect(response.headers()["set-cookie"]).toBeUndefined();
});

test("a burst of health checks from one visitor is not rate limited by Porchlet (D12)", async ({ request }) => {
  const statuses = [];
  for (let i = 0; i < 30; i++) statuses.push((await request.get("/api/health")).status());
  expect(statuses.filter((s) => s !== 200)).toEqual([]);
});

test.describe("with Supabase unreachable", () => {
  let app: UnavailableApp;
  test.beforeAll(async () => {
    test.setTimeout(90_000);
    app = await startUnavailableApp();
  });
  test.afterAll(async () => {
    await app?.stop();
  });

  test("/api/health answers 503 and exactly {\"status\":\"unavailable\"}, uncached, with no detail", async ({ request }) => {
    const response = await request.get(`${app.url}/api/health`);
    expect(response.status()).toBe(503);
    expect(await response.text()).toBe('{"status":"unavailable"}');
    expect(response.headers()["cache-control"]).toBe("no-store");
    expect(response.headers()["content-type"]).toMatch(/^application\/json/);
    expect(response.headers()["set-cookie"]).toBeUndefined();
  });
});
