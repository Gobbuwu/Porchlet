import { startApp } from "@e2e/support/app-server";
import { confirmedUser, enrolledUser, submitCode } from "@e2e/support/mfa";
import { openProject, upload } from "@e2e/support/files";
import { expect, randomIp, test } from "@e2e/support/test";
import { alertIn, fillLogin } from "@e2e/support/users";
import { addMember, createProject, createWorkspace, logInAsAdmin, uniqueName } from "@e2e/support/workspaces";

// Issue #270 (spec #260 US10, D10; ASVS 5.0.0 16.2.1, 16.2.5, 16.3.1 to 16.3.3): each security event
// writes one line of JSON to the server's output, and no line holds what a visitor typed. The events
// run on an app server of the test's own, so that its output holds nothing else.
test.skip(({ browserName }) => browserName !== "chromium", "server-side behaviour: one browser is enough");
test.describe.configure({ timeout: 90_000 });

type Line = { time: string; type: string; event: string; outcome: string; reason?: string; user?: string; account?: string; action?: string };

const linesIn = (output: string): Line[] =>
  output.split("\n").filter((l) => l.startsWith("{")).map((l) => JSON.parse(l) as Line).filter((l) => l.type === "security");

test("sign-in, second factor, password change, refused actions and sign-out are each logged, without what was typed", async ({
  browser,
}) => {
  const adminContext = await browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": randomIp() } });
  const adminPage = await adminContext.newPage();
  await logInAsAdmin(adminPage);
  const wid = await createWorkspace(adminPage, uniqueName("Security log"));
  await createProject(adminPage, "Plan");

  const user = await confirmedUser(browser, "security-log");
  const protectedUser = await enrolledUser(browser, "security-log-2fa");
  const app = await startApp();
  try {
    const context = await browser.newContext({ baseURL: app.origin, extraHTTPHeaders: { "x-forwarded-for": randomIp() } });
    const page = await context.newPage();
    const last = async (event: string, outcome: string) => {
      const find = () => linesIn(app.output()).filter((l) => l.event === event && l.outcome === outcome).at(-1);
      await expect.poll(find, `${event} ${outcome}`).toBeTruthy();
      return find()!;
    };

    // Sign-in: the wrong password, then the right one.
    await page.goto(`${app.origin}/login`);
    await fillLogin(page, user.email, "wrong-password-typed");
    await expect(alertIn(page)).toBeVisible();
    const failed = await last("sign-in", "failure");
    expect(failed.reason).toBe("wrong-credentials");
    expect(new Date(failed.time).toISOString(), "UTC").toBe(failed.time);
    expect(failed.account, "attempts on one account can be told apart from others").toMatch(/^[0-9a-f]{32}$/);
    await fillLogin(page, user.email, user.password);
    await expect(page).toHaveURL(/\/w$/);
    const signedIn = await last("sign-in", "success");
    expect(signedIn.user).toMatch(/^[0-9a-f-]{36}$/);
    expect(signedIn.account).toBe(failed.account);

    // An owner's action that the database refuses to a session without a second factor.
    await addMember(context, wid, "owner");
    await openProject(page, wid, "Plan");
    await upload(page, "typed-name.txt", "text/plain", Buffer.from("typed-content"));
    const refused = await last("workspace-action", "failure");
    expect(refused).toMatchObject({ reason: "mfa-required", user: signedIn.user });
    expect(refused.action).toBeTruthy();

    // A file that isn't the person's to read.
    expect((await context.request.get(`${app.origin}/files/00000000-0000-4000-8000-000000000270`)).status()).toBe(404);
    expect(await last("file-download", "failure")).toMatchObject({ reason: "not-allowed", user: signedIn.user });

    // A new password, refused and then saved.
    await page.goto(`${app.origin}/reset`);
    await page.getByLabel("Current password").fill(user.password);
    await page.getByLabel(/^New password/).fill("basketball123");
    await page.getByRole("button", { name: "Save new password" }).click();
    await expect(alertIn(page)).toBeVisible();
    expect(await last("password-change", "failure")).toMatchObject({ reason: "common-password", user: signedIn.user });
    const next = `${user.password}-new`;
    await page.getByLabel("Current password").fill(user.password);
    await page.getByLabel(/^New password/).fill(next);
    await page.getByRole("button", { name: "Save new password" }).click();
    await expect(page).toHaveURL(/\/w/);
    expect((await last("password-change", "success")).user).toBe(signedIn.user);

    await page.goto(`${app.origin}/w`);
    await page.getByRole("button", { name: "Log out" }).click();
    expect((await last("sign-out", "success")).user).toBe(signedIn.user);
    // The log line comes before the browser has left the page: opening the next one now would cut that off.
    await expect(page).toHaveURL(/\/login\?notice=signed-out/);

    // The second factor: a wrong code, then the right one.
    await page.goto(`${app.origin}/login`);
    await fillLogin(page, protectedUser.email, protectedUser.password);
    await expect(page).toHaveURL(/\/mfa/);
    const wrong = protectedUser.factor.wrong();
    await submitCode(page, wrong);
    await expect(alertIn(page)).toHaveText("That code is wrong. Try again.");
    expect((await last("second-factor", "failure")).reason).toBe("mfa-code-wrong");
    const right = protectedUser.factor.next();
    await submitCode(page, right);
    await expect(page).toHaveURL(/\/w$/);
    await last("second-factor", "success");

    // Nothing a visitor typed, and no token, is in the output.
    const typed = [user.email, protectedUser.email, user.password, next, "wrong-password-typed", "basketball123", "typed-name", "typed-content"];
    for (const value of typed) expect(app.output(), "the output holds nothing typed").not.toContain(value);
    expect(app.output()).not.toMatch(/eyJ[\w-]+\.[\w-]+\./);
    for (const code of [wrong, right]) expect(app.output(), "the output holds no code").not.toContain(`"${code}"`);
    await context.close();
  } finally {
    await app.stop();
    await adminContext.close();
  }
});

test("a reached limit is logged as the reason", async ({ browser }) => {
  const app = await startApp();
  try {
    const context = await browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": randomIp() } });
    const page = await context.newPage();
    const email = `security-log-limit-${Date.now()}@example.test`;
    for (let i = 0; i < 6; i++) {
      await page.goto(`${app.origin}/login`);
      await fillLogin(page, email, "wrong-password-typed");
      await expect(page.locator('main [role="alert"]')).toBeVisible();
    }
    await expect.poll(() => linesIn(app.output()).map((l) => l.reason)).toEqual([
      ...Array<string>(5).fill("wrong-credentials"),
      "too-many-attempts",
    ]);
    expect(app.output()).not.toContain(email);
    await context.close();
  } finally {
    await app.stop();
  }
});
