import { publicClient, readSession, sessionClient, supabaseEnv } from "@e2e/support/clients";
import { confirmedUser } from "@e2e/support/mfa";
import { fillSetUpPassword } from "@e2e/support/settings";
import { expect, randomIp, test } from "@e2e/support/test";
import { alertIn, fillLogin } from "@e2e/support/users";
import type { Browser, Page } from "@playwright/test";

// ADR 0069: the account's sessions on /settings, and the password that a change to the account's
// protection asks for.

const section = (page: Page) => page.getByRole("region", { name: "Where you're signed in" });
const sessions = (page: Page) => section(page).getByRole("list", { name: "Sessions" }).getByRole("listitem");

async function logIn(browser: Browser, user: { email: string; password: string }, javaScriptEnabled = true) {
  const context = await browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": randomIp() }, javaScriptEnabled });
  const page = await context.newPage();
  await page.goto("/login");
  await fillLogin(page, user.email, user.password);
  await expect(page).toHaveURL(/\/w$/);
  return page;
}

async function end(page: Page, password: string, choice?: number) {
  if (choice !== undefined) await section(page).getByLabel("Session to end").selectOption({ index: choice });
  await section(page).getByLabel("Current password").fill(password);
  await section(page).getByRole("button", { name: "End session" }).click();
}

for (const js of [true, false]) {
  test(`a person ends their other sessions, which stop at once (JavaScript ${js ? "on" : "off"})`, async ({ browser }) => {
    const user = await confirmedUser(browser, "sessions-all");
    const here = await logIn(browser, user, js);
    const there = await logIn(browser, user);
    const stolen = await readSession(there.context());
    const api = await sessionClient(there.context());
    expect((await api.from("profiles").select("id")).data, "a live session reads its profile").toHaveLength(1);

    await here.goto("/settings");
    await expect(sessions(here).first()).toContainText("This browser");
    const before = await sessions(here).count();
    expect(before).toBeGreaterThanOrEqual(2);
    await expect(sessions(here).first().locator("time").first()).toHaveText(/^\d{4}-\d\d-\d\d \d\d:\d\d UTC$/);

    // A wrong password ends nothing.
    await end(here, "not-the-password");
    await expect(alertIn(here)).toHaveText("Your current password is wrong.");
    await expect(sessions(here)).toHaveCount(before);

    await end(here, user.password);
    await expect(section(here).getByRole("status")).toHaveText("Ended. Any browser you signed out has to log in again.");
    await expect(sessions(here)).toHaveCount(1);
    await expect(section(here).getByRole("button", { name: "End session" })).toHaveCount(0);

    // The ended session: its browser is sent to log in and stays there, and its token is dead.
    await there.goto("/settings");
    await expect(there).toHaveURL(/\/login\?next=%2Fsettings$/);
    await there.goto("/login");
    await expect(there).toHaveURL(/\/login$/);
    const { url, key } = supabaseEnv();
    const rows = await fetch(`${url}/rest/v1/profiles?select=id`, {
      headers: { apikey: key, authorization: `Bearer ${stolen.access_token}` },
    });
    expect(await rows.json()).toEqual([]);
    expect((await publicClient().auth.refreshSession({ refresh_token: stolen.refresh_token })).error).not.toBeNull();

    await here.goto("/w");
    await expect(here).toHaveURL(/\/w$/);
    await here.context().close();
    await there.context().close();
  });
}

test("one chosen session is ended and the others stay", async ({ browser }) => {
  const user = await confirmedUser(browser, "sessions-one");
  const here = await logIn(browser, user);
  await here.goto("/settings");
  const before = await sessions(here).count();
  const there = await logIn(browser, user);
  await here.goto("/settings");
  await expect(sessions(here)).toHaveCount(before + 1);
  await end(here, user.password, 1); // the most recently used of the others
  await expect(sessions(here)).toHaveCount(before);
  await there.goto("/w");
  await expect(there).toHaveURL(/\/login\?next=%2Fw$/);
  await here.context().close();
  await there.context().close();
});

test("a logged-out session's token reads nothing", async ({ browser }) => {
  const user = await confirmedUser(browser, "sessions-logout");
  const page = await logIn(browser, user);
  const { access_token } = await readSession(page.context());
  await page.getByRole("button", { name: "Log out" }).click();
  await expect(page).toHaveURL(/\/login/);
  const { url, key } = supabaseEnv();
  const rows = await fetch(`${url}/rest/v1/profiles?select=id`, { headers: { apikey: key, authorization: `Bearer ${access_token}` } });
  expect(await rows.json()).toEqual([]);
  await page.context().close();
});

test("setting up an authenticator asks for the current password, within the login limits", async ({ browser }) => {
  const user = await confirmedUser(browser, "sessions-enrol");
  const page = await logIn(browser, user);
  const setUp = async (password: string) => {
    await page.goto("/settings");
    await fillSetUpPassword(page, password);
    await page.getByRole("button", { name: "Set up two-factor sign-in" }).click();
  };
  for (let i = 0; i < 5; i++) {
    await setUp("not-the-password");
    await expect(alertIn(page)).toHaveText("Your current password is wrong.");
  }
  await expect(page.getByRole("img", { name: "QR code for your authenticator app" })).toHaveCount(0);
  await setUp(user.password);
  await expect(alertIn(page)).toHaveText("Too many attempts, try again later.");
  await page.context().close();
});

test("deleting the account signs its other browsers out on their next page", async ({ browser }) => {
  const user = await confirmedUser(browser, "sessions-deleted");
  const here = await logIn(browser, user);
  const there = await logIn(browser, user);
  await here.goto("/settings");
  const form = here.getByRole("region", { name: "Delete account" });
  await form.getByLabel("Current password").fill(user.password);
  await form.getByRole("button", { name: "Delete my account" }).click();
  await expect(here.getByRole("status")).toHaveText("Your account has been deleted.");
  await there.goto("/settings");
  await expect(there).toHaveURL(/\/login\?next=%2Fsettings$/);
  await there.goto("/login");
  await expect(there).toHaveURL(/\/login$/);
  await here.context().close();
  await there.context().close();
});
