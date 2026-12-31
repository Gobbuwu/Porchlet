import type { Page } from "@playwright/test";
import { enrolledUser, logInToChallenge, submitCode } from "@e2e/support/mfa";
import { recorded, recordMotion } from "@e2e/support/motion";
import { startSlowRest } from "@e2e/support/slow-rest";
import { expect, test } from "@e2e/support/test";
import { startUnavailableApp } from "@e2e/support/unavailable-app";
import { fillLogin, signUpAndConfirm } from "@e2e/support/users";

// Issue #352, spec #299 D15, D22, ADR 0075: the wait after "Log in" on a real phone.
// UI contract: while the server checks a password or a code, the pressed button lights up (its
// box-shadow changes) and isn't faded. That says "checking", never "accepted": the door stays shut.
const TOLD_WITHIN = 400;

async function slowApp(delays: Record<string, number>) {
  const rest = await startSlowRest(delays);
  const app = await startUnavailableApp(rest.url);
  return {
    url: app.url,
    arrivals: rest.arrivals,
    stop: async () => {
      await app.stop();
      await rest.stop();
    },
  };
}

const shadow = (page: Page, name: string) =>
  page.getByRole("button", { name }).evaluate((button) => getComputedStyle(button).boxShadow);

async function expectLit(page: Page, name: string, before: string) {
  const button = page.getByRole("button", { name });
  await expect(button).not.toHaveCSS("box-shadow", before, { timeout: TOLD_WITHIN });
  await expect(button).toHaveCSS("opacity", "1", { timeout: TOLD_WITHIN });
  await expect(page.locator('[data-door="open"]')).toHaveCount(0);
}

for (const reducedMotion of ["no-preference", "reduce"] as const) {
  test(`AC1: Log in lights up while the password is checked, and goes back when it is refused (motion: ${reducedMotion})`, async ({ page }) => {
    const app = await slowApp({ "/auth/v1/token": 1500 });
    try {
      await page.emulateMedia({ reducedMotion });
      await recordMotion(page);
      await page.goto(`${app.url}/login`);
      const before = await shadow(page, "Log in");
      await fillLogin(page, "nobody@example.test", "wrong-password-123");
      await expectLit(page, "Log in", before);
      await expect(page.locator('main [role="alert"]:visible')).toBeVisible();
      await expect(page.getByRole("button", { name: "Log in" })).toHaveCSS("box-shadow", before);
      const { animations, violations } = await recorded(page);
      if (reducedMotion === "reduce") expect(animations.filter((a) => a.duration > 1)).toEqual([]);
      expect(violations).toEqual([]);
    } finally {
      await app.stop();
    }
  });
}

test("AC1: Verify lights up while the code is checked", async ({ browser, page }) => {
  test.setTimeout(60_000);
  const user = await enrolledUser(browser, "wait-code");
  await logInToChallenge(page, user);
  // A code takes from two limits, so it waits twice this.
  const app = await slowApp({ "/rest/v1/rpc/rate_limit_take": 700 });
  try {
    await page.goto(`${app.url}/mfa`);
    const before = await shadow(page, "Verify");
    await submitCode(page, user.factor.next());
    await expectLit(page, "Verify", before);
    await expect(page).toHaveURL(/\/w$/);
  } finally {
    await app.stop();
  }
});

test("AC2: once the password is right, the server's remaining checks run together", async ({ browser, page }) => {
  test.setTimeout(60_000);
  const user = await signUpAndConfirm(await (await browser.newContext()).newPage(), "wait-together");
  const release = "/rest/v1/rpc/rate_limit_release";
  const app = await slowApp({ [release]: 2000 });
  try {
    await page.goto(`${app.url}/login`);
    await fillLogin(page, user.email, user.password);
    await expect(page).toHaveURL(/\/w$/);
    const at = (path: string, after = 0) => app.arrivals.find((a) => a.path === path && a.at >= after)?.at;
    const signedIn = at("/auth/v1/token")!;
    const released = at(release, signedIn)!;
    const secondFactor = at("/auth/v1/user", signedIn)!;
    expect(Math.abs(secondFactor - released)).toBeLessThan(1000);
  } finally {
    await app.stop();
  }
});
