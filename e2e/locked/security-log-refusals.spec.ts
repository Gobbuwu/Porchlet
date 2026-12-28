import { startApp } from "@e2e/support/app-server";
import { confirmedUser, enrolledUser, logInToChallenge, submitCode } from "@e2e/support/mfa";
import { expect, randomIp, test } from "@e2e/support/test";
import { fillLogin, signUp } from "@e2e/support/users";
import { createWorkspace, logInAsAdmin, uniqueName } from "@e2e/support/workspaces";
import type { Browser, Locator, Page } from "@playwright/test";

// Issue #270 (ADR 0070; ASVS 5.0.0 16.3.1 to 16.3.3): refusals that come before the usual checks, or
// that the page hides, are logged too.
test.skip(({ browserName }) => browserName !== "chromium", "server-side behaviour: one browser is enough");
test.describe.configure({ timeout: 90_000 });

type Line = { type: string; event: string; outcome: string; reason?: string; user?: string; account?: string; action?: string };

async function onOwnApp(browser: Browser, run: (origin: string, find: (event: string) => Promise<Line>, page: Page) => Promise<void>) {
  const app = await startApp();
  const context = await browser.newContext({ baseURL: app.origin, extraHTTPHeaders: { "x-forwarded-for": randomIp() } });
  const find = async (event: string) => {
    const last = () =>
      app
        .output()
        .split("\n")
        .filter((l) => l.startsWith("{"))
        .map((l) => JSON.parse(l) as Line)
        .filter((l) => l.type === "security" && l.event === event)
        .at(-1);
    await expect.poll(last, event).toBeTruthy();
    return last()!;
  };
  try {
    await run(app.origin, find, await context.newPage());
  } finally {
    await context.close();
    await app.stop();
  }
}

const setValue = (field: Locator, value: string) =>
  field.evaluate((el, v) => {
    (el as HTMLInputElement).value = v;
  }, value);

test("a sign-up for an address that has an account is logged as refused, and the page doesn't say so", async ({ browser }) => {
  const user = await confirmedUser(browser, "security-log-exists");
  await onOwnApp(browser, async (_origin, find, page) => {
    await signUp(page, user.email);
    expect(await find("sign-up")).toMatchObject({ outcome: "failure", reason: "account-exists" });
    expect((await find("sign-up")).account).toMatch(/^[0-9a-f]{32}$/);
  });
});

test("a workspace action with a malformed id is logged as refused", async ({ browser, page: adminPage }) => {
  await logInAsAdmin(adminPage);
  await createWorkspace(adminPage, uniqueName("Security log ids"));
  const path = new URL(adminPage.url()).pathname;
  const cookies = await adminPage.context().cookies();
  await onOwnApp(browser, async (_origin, find, page) => {
    await page.context().addCookies(cookies);
    await page.goto(path);
    const form = page.locator("form").filter({ has: page.getByRole("button", { name: "Create project" }) });
    await form.getByLabel("Project name").fill("Plan");
    await setValue(form.locator('input[name="workspace_id"]'), "typed-id");
    await form.getByRole("button", { name: "Create project" }).click();
    const line = await find("workspace-action");
    expect(line).toMatchObject({ outcome: "failure", reason: "not-allowed" });
    expect(line.action).toBeTruthy();
  });
});

test("removing an authenticator that isn't the person's, and ending a session that isn't one, are logged as refused", async ({
  browser,
}) => {
  const user = await enrolledUser(browser, "security-log-refusals");
  await onOwnApp(browser, async (_origin, find, page) => {
    await logInToChallenge(page, user);
    await submitCode(page, user.factor.next());
    await expect(page).toHaveURL(/\/w$/);
    await page.goto("/settings");
    const removal = page.locator("form").filter({ has: page.locator('input[name="factor"]') });
    await setValue(removal.locator('input[name="factor"]'), "00000000-0000-4000-8000-000000000270");
    await removal.getByRole("textbox").fill("123456");
    await removal.getByRole("button").click();
    const refused = await find("authenticator-remove");
    expect(refused).toMatchObject({ outcome: "failure", reason: "mfa-code-wrong" });
    expect(refused.user).toMatch(/^[0-9a-f-]{36}$/);
  });
  const other = await confirmedUser(browser, "security-log-session");
  await onOwnApp(browser, async (_origin, find, page) => {
    await page.goto("/login");
    await fillLogin(page, other.email, other.password);
    await expect(page).toHaveURL(/\/w$/);
    await page.goto("/settings");
    const section = page.getByRole("region", { name: "Where you're signed in" });
    await section.getByLabel("Session to end").evaluate((el) => {
      const option = (el as HTMLSelectElement).options[0];
      option.value = "typed-session";
      option.selected = true;
    });
    await section.getByLabel("Current password").fill(other.password);
    await section.getByRole("button", { name: "End session" }).click();
    expect(await find("sessions-end")).toMatchObject({ outcome: "failure", reason: "something-went-wrong" });
  });
});
