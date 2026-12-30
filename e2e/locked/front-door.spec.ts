import type { Browser, Page } from "@playwright/test";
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

// The pictures a page asks for, by address. The lamp is the only picture the signed-out pages have,
// so this finds it however it is put on the page.
async function pictures(page: Page, url: string): Promise<string[]> {
  const asked: string[] = [];
  const note = (r: { resourceType(): string; url(): string }) => {
    const { pathname } = new URL(r.url());
    if (r.resourceType() === "image" && pathname !== "/favicon.ico") asked.push(pathname);
  };
  page.on("request", note);
  await page.goto(url, { waitUntil: "networkidle" });
  page.off("request", note);
  return asked;
}

async function lampOn(browser: Browser, width: number, height: number) {
  const context = await browser.newContext({ viewport: { width, height }, extraHTTPHeaders: { "x-forwarded-for": randomIp() } });
  const page = await context.newPage();
  const front = await pictures(page, "/");
  const login = await pictures(page, "/login");
  await context.close();
  return { front, login };
}

test("of the signed-out pages, only the front door, log-in and the two-factor step have the lamp", async ({ browser }) => {
  test.setTimeout(90_000);
  const wide = await lampOn(browser, 1280, 860);
  expect(wide.front, "pictures on /").toHaveLength(1);
  expect(wide.login, "pictures on /login").toEqual(wide.front);

  // One picture per screen size (D18): a phone loads the narrow one, and only it.
  const phone = await lampOn(browser, 390, 760);
  expect(phone.front, "pictures on / at phone size").toHaveLength(1);
  expect(phone.front).not.toEqual(wide.front);
  expect(phone.login).toEqual(phone.front);

  const user = await enrolledUser(browser, "door-mfa");
  const challenged = await browser.newContext({ viewport: { width: 1280, height: 860 }, extraHTTPHeaders: { "x-forwarded-for": randomIp() } });
  const challenge = await challenged.newPage();
  await logInToChallenge(challenge, user);
  expect(await pictures(challenge, "/mfa"), "pictures on /mfa").toEqual(wide.front);
  await challenged.close();

  const member = await browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": randomIp() } });
  const page = await member.newPage();
  const token = "0".repeat(64);
  for (const url of ["/signup", "/forgot", "/setup", `/auth/confirm?type=email&token_hash=${token}`]) {
    expect(await pictures(page, url), `pictures on ${url}`).toEqual([]);
  }
  await signUpAndConfirm(page, "door-member");
  for (const url of ["/reset", `/invite?token=${token}`]) {
    expect(await pictures(page, url), `pictures on ${url}`).toEqual([]);
  }
  await member.close();
});
