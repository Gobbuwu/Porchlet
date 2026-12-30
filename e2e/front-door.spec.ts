import type { Browser, BrowserContext, Page } from "@playwright/test";
import { enrolledUser, logInToChallenge } from "@e2e/support/mfa";
import { expect, randomIp, test } from "@e2e/support/test";
import { signUpAndConfirm } from "@e2e/support/users";

// The front door and the lamp (spec #299 D1, D14, D16; ticket #306).

const SENTENCE = "Where clients see your work and say yes.";

async function expectFrontDoor(page: Page) {
  const main = page.getByRole("main");
  await expect(main.getByRole("heading")).toHaveText([SENTENCE]);
  await expect(main.getByRole("paragraph")).toHaveCount(0);
  await expect(main.getByRole("link")).toHaveText(["Log in", "Create an account"]);
  await expect(main.getByRole("link", { name: "Log in" })).toHaveAttribute("href", "/login");
  await expect(main.getByRole("link", { name: "Create an account" })).toHaveAttribute("href", "/signup");
}

test("the front door is one sentence and two links, with and without JavaScript", async ({ browser }) => {
  for (const javaScriptEnabled of [true, false]) {
    const context = await browser.newContext({ javaScriptEnabled, extraHTTPHeaders: { "x-forwarded-for": randomIp() } });
    const page = await context.newPage();
    await page.goto("/");
    await expectFrontDoor(page);
    await context.close();
  }
});

test("the front door shows the message a redirect brings", async ({ page }) => {
  await page.goto("/?notice=account-deleted");
  await expect(page.getByRole("status")).toHaveText("Your account has been deleted.");
  await expectFrontDoor(page);
});

type State = Awaited<ReturnType<BrowserContext["storageState"]>>;

// The pictures a page asks for, by address. The lamp is the only picture the signed-out pages have,
// so this finds it however it is put on the page. Each page gets a context of its own: WebKit shows
// a picture it already holds without asking again.
async function pictures(browser: Browser, url: string, { width = 1280, height = 860, state }: { width?: number; height?: number; state?: State } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, storageState: state, extraHTTPHeaders: { "x-forwarded-for": randomIp() } });
  const page = await context.newPage();
  const asked: string[] = [];
  page.on("request", (r) => {
    const { pathname } = new URL(r.url());
    if (r.resourceType() === "image" && pathname !== "/favicon.ico") asked.push(pathname);
  });
  await page.goto(url, { waitUntil: "networkidle" });
  // A redirect would make this another page's answer.
  expect(new URL(page.url()).pathname).toBe(new URL(url, page.url()).pathname);
  await context.close();
  return asked;
}

async function stateAfter(browser: Browser, act: (page: Page) => Promise<unknown>): Promise<State> {
  const context = await browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": randomIp() } });
  await act(await context.newPage());
  const state = await context.storageState();
  await context.close();
  return state;
}

test("of the signed-out pages, only the front door, log-in and the two-factor step have the lamp", async ({ browser }) => {
  test.setTimeout(90_000);
  const wide = await pictures(browser, "/");
  expect(wide, "pictures on /").toHaveLength(1);
  expect(await pictures(browser, "/login"), "pictures on /login").toEqual(wide);

  // One picture per screen size (D18): a phone loads the narrow one, and only it.
  const phone = { width: 390, height: 760 };
  const narrow = await pictures(browser, "/", phone);
  expect(narrow, "pictures on / at phone size").toHaveLength(1);
  expect(narrow).not.toEqual(wide);
  expect(await pictures(browser, "/login", phone)).toEqual(narrow);

  const user = await enrolledUser(browser, "door-mfa");
  const challenged = await stateAfter(browser, (page) => logInToChallenge(page, user));
  expect(await pictures(browser, "/mfa", { state: challenged }), "pictures on /mfa").toEqual(wide);

  const token = "0".repeat(64);
  for (const url of ["/signup", "/forgot", "/setup", `/auth/confirm?type=email&token_hash=${token}`]) {
    expect(await pictures(browser, url), `pictures on ${url}`).toEqual([]);
  }
  const member = await stateAfter(browser, (page) => signUpAndConfirm(page, "door-member"));
  for (const url of ["/reset", `/invite?token=${token}`]) {
    expect(await pictures(browser, url, { state: member }), `pictures on ${url}`).toEqual([]);
  }
});
