import { aalOf, enrolFactor, enrolledUser, logInToChallenge, submitCode } from "@e2e/support/mfa";
import { expect, randomIp, test } from "@e2e/support/test";
import { alertIn, openResetLink } from "@e2e/support/users";

// Ticket #111 (spec #104: US2, US6, D4, D5, U2, U6; ADR 0050 decisions 4 and 5): the challenge page
// /mfa and the proxy's redirect to it. Locked test (ADR 0049): it fails on main, where /mfa does not
// exist, and the implementation PR moves it to e2e/ unchanged.
//
// The contract these tests pin (also in the PR description):
// - /mfa: h1 "Two-factor sign-in"; field "Code from your authenticator app"; button "Verify"; a
//   radio group "Authenticator" (one radio per factor, named by the factor's friendly name) only
//   when the user has more than one verified factor. A plain form (ADR 0018), so it works without
//   JavaScript.
// - A wrong code answers [role=alert] "That code is wrong. Try again." (code mfa-code-wrong); over
//   100 wrong codes in a day for the account, "Too many attempts, try again later." (code
//   too-many-attempts), the right code included. A right code goes to `next` (default /w) at AAL2.
// - The proxy sends an AAL1 session whose user has a verified factor from /w, /settings, /invite
//   and /files (and below them) to /mfa?next=<path>; this comes before the /reset redirect.

const WRONG = "That code is wrong. Try again.";
const TOO_MANY = "Too many attempts, try again later.";
const PROTECTED = ["/w", "/settings", "/invite", "/files"];

const isMfa = (next: string) => (url: URL) => url.pathname === "/mfa" && url.searchParams.get("next") === next;
const isPath = (path: string) => (url: URL) => url.pathname === path;

test("an enrolled user is sent to /mfa from every protected page, and a right code returns to next at AAL2", async ({
  browser,
  page,
}) => {
  const user = await enrolledUser(browser, "mfa-redirect");
  await logInToChallenge(page, user);
  // The password login sent the user to the default page, which sent them on to the challenge.
  expect(new URL(page.url()).searchParams.get("next")).toBe("/w");
  expect(await aalOf(page.context())).toBe("aal1");
  // One factor: no picker.
  await expect(page.getByRole("group", { name: "Authenticator" })).toHaveCount(0);
  await expect(page.getByLabel("Code from your authenticator app")).toBeVisible();

  for (const path of PROTECTED) {
    await page.goto(path);
    await expect(page, `${path} redirects`).toHaveURL(isMfa(path));
  }
  // A page below a protected one keeps its whole path.
  const deep = "/w/6f1c2b9e-3d4a-4e5f-8a7b-1c2d3e4f5a6b";
  await page.goto(deep);
  await expect(page).toHaveURL(isMfa(deep));

  await submitCode(page, user.factor.next());
  await expect(page).toHaveURL(isPath(deep));
  expect(await aalOf(page.context())).toBe("aal2");

  // The session now passes every protected page: no further redirect to /mfa.
  await page.goto("/w");
  await expect(page).toHaveURL(isPath("/w"));
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Workspaces");
});

test("without a next a right code goes to /w, and a next outside the site is ignored", async ({ browser, page }) => {
  const user = await enrolledUser(browser, "mfa-default");
  await logInToChallenge(page, user);
  const host = new URL(page.url()).host;
  await page.goto("/mfa?next=https://evil.example/");
  await submitCode(page, user.factor.next());
  await expect(page).toHaveURL((url) => url.host === host && url.pathname === "/w");
  expect(await aalOf(page.context())).toBe("aal2");
});

test("a wrong code is refused with its message, keeps the session at AAL1 and keeps next", async ({ browser, page }) => {
  const user = await enrolledUser(browser, "mfa-wrong");
  await logInToChallenge(page, user);
  await page.goto("/settings");
  await expect(page).toHaveURL(isMfa("/settings"));

  await submitCode(page, user.factor.wrong());
  await expect(alertIn(page)).toHaveText(WRONG);
  await expect(page).toHaveURL(isMfa("/settings"));
  expect(await aalOf(page.context())).toBe("aal1");
  await page.goto("/w");
  await expect(page).toHaveURL(isMfa("/w"));

  // The right code still works after a wrong one.
  await page.goto("/mfa?next=/settings");
  await submitCode(page, user.factor.next());
  await expect(page).toHaveURL(isPath("/settings"));
  expect(await aalOf(page.context())).toBe("aal2");
});

test("the 101st wrong code of a day is refused as too many attempts, also with the right code", async ({
  browser,
  page,
}) => {
  test.setTimeout(180_000);
  const user = await enrolledUser(browser, "mfa-limit");
  await logInToChallenge(page, user);
  const origin = new URL(page.url()).origin;

  // 98 wrong codes posted straight at the page's form, to keep the test fast: the hidden fields a
  // form carries (the ones Next.js adds to a Server Action form, and next) are read from the
  // page's server HTML (React removes Next.js's action field from the DOM when it hydrates), and
  // the code is replaced. The post is multipart, as a browser's form post to a Server Action is:
  // Next.js does not run URL-encoded action posts. A status of 400 or more would mean the post
  // itself was refused, not the code (a form answer is a redirect or a page).
  const html = await (await page.request.get(page.url())).text();
  // Only the form with the code field: another form on the page (Log out) has its own action field.
  const field = html.indexOf('name="code"');
  const form = html.slice(html.lastIndexOf("<form", field), html.indexOf("</form>", field));
  const attr = (tag: string, name: string) =>
    [...tag.matchAll(/\s([^\s=]+)="([^"]*)"/g)].find((m) => m[1] === name)?.[2];
  const unescape = (v: string) =>
    v.replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
  const hidden = [...form.matchAll(/<input\b[^>]*>/g)]
    .map((m) => m[0])
    .filter((tag) => attr(tag, "type") === "hidden" && attr(tag, "name"))
    .map((tag) => [unescape(attr(tag, "name")!), unescape(attr(tag, "value") ?? "")] as const);
  expect(hidden.length, "the form's own hidden fields").toBeGreaterThan(0);
  const post = (code: string) =>
    page.request.post(page.url(), {
      multipart: { ...Object.fromEntries(hidden), code },
      headers: { origin },
      maxRedirects: 0,
      failOnStatusCode: false,
    });
  for (let i = 0; i < 98; i++) {
    const res = await post(user.factor.wrong(i));
    expect(res.status(), `wrong code ${i + 1}`).toBeLessThan(400);
  }
  // The 99th and 100th through the form: each is a wrong code, not yet a refusal for the limit.
  for (const n of [98, 99]) {
    await page.goto("/mfa");
    await submitCode(page, user.factor.wrong(n));
    await expect(alertIn(page), `wrong code ${n + 1}`).toHaveText(WRONG);
  }
  // The 101st is refused whatever it is: a wrong one, then the right one.
  await page.goto("/mfa");
  await submitCode(page, user.factor.wrong(100));
  await expect(alertIn(page)).toHaveText(TOO_MANY);
  await page.goto("/mfa");
  await submitCode(page, user.factor.next());
  await expect(alertIn(page)).toHaveText(TOO_MANY);
  expect(await aalOf(page.context())).toBe("aal1");
  await page.goto("/w");
  await expect(page).toHaveURL(isMfa("/w"));

  // The limit is the account's, not the visitor's: another address gets the same refusal.
  const other = await browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": randomIp() } });
  const otherPage = await other.newPage();
  await logInToChallenge(otherPage, user);
  await submitCode(otherPage, user.factor.next());
  await expect(alertIn(otherPage)).toHaveText(TOO_MANY);
  await other.close();
});

test("a session from a reset link must pass /mfa too, and the code raises it to AAL2 (U2)", async ({ browser, page }) => {
  const user = await enrolledUser(browser, "mfa-reset");
  await openResetLink(page, user.email);
  expect(await aalOf(page.context())).toBe("aal1");
  // The link gave no second factor: protected pages ask for the code before anything else, also
  // before the reset page's own "choose a new password" redirect.
  await page.goto("/w");
  await expect(page).toHaveURL(isMfa("/w"));
  await submitCode(page, user.factor.next());
  // Raised to AAL2; the reset link's session still has to save a new password.
  await expect(page).toHaveURL(/\/reset\?error=new-password-required$/);
  expect(await aalOf(page.context())).toBe("aal2");
});

test("the same code used twice is refused the second time (U6)", async ({ browser, page }) => {
  const user = await enrolledUser(browser, "mfa-replay");
  const code = user.factor.next();
  await logInToChallenge(page, user);
  await submitCode(page, code);
  await expect(page).toHaveURL(isPath("/w"));

  // Another browser, another session of the same user, the code that was just accepted.
  const other = await browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": randomIp() } });
  const otherPage = await other.newPage();
  await logInToChallenge(otherPage, user);
  await submitCode(otherPage, code);
  await expect(alertIn(otherPage)).toHaveText(WRONG);
  expect(await aalOf(other)).toBe("aal1");
  // The next step's code is accepted, so the refusal was about the reuse and nothing else.
  await submitCode(otherPage, user.factor.next());
  await expect(otherPage).toHaveURL(isPath("/w"));
  expect(await aalOf(other)).toBe("aal2");
  await other.close();
});

test("with two factors the page asks which one, and each factor's code passes only for that factor", async ({
  browser,
  page,
}) => {
  const user = await enrolledUser(browser, "mfa-picker", "Phone");
  const backup = await enrolFactor(user, "Backup", user.factor);
  await logInToChallenge(page, user);

  const picker = page.getByRole("group", { name: "Authenticator" });
  await expect(picker.getByRole("radio")).toHaveCount(2);
  await picker.getByRole("radio", { name: "Phone", exact: true }).check();
  // The backup's code with the phone selected is wrong.
  await submitCode(page, backup.next());
  await expect(alertIn(page)).toHaveText(WRONG);
  await picker.getByRole("radio", { name: "Backup", exact: true }).check();
  await submitCode(page, backup.next());
  await expect(page).toHaveURL(isPath("/w"));
  expect(await aalOf(page.context())).toBe("aal2");
});

test.describe("without JavaScript", () => {
  test.use({ javaScriptEnabled: false });

  test("the challenge is a plain form: a wrong code, then the right one, to next", async ({ browser, page }) => {
    const user = await enrolledUser(browser, "mfa-nojs");
    await logInToChallenge(page, user);
    await page.goto("/files");
    await expect(page).toHaveURL(isMfa("/files"));

    await submitCode(page, user.factor.wrong());
    await expect(alertIn(page)).toHaveText(WRONG);
    // The answer comes back as a redirect to the same page, which keeps where to go next.
    expect(new URL(page.url()).searchParams.get("next")).toBe("/files");

    await submitCode(page, user.factor.next());
    await expect(page).toHaveURL(isPath("/files"));
    expect(await aalOf(page.context())).toBe("aal2");
  });
});
