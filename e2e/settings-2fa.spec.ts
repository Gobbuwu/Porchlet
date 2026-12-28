import { aalOf, aalOfToken, Authenticator, confirmedUser, enrolledUser, logInToChallenge, submitCode } from "@e2e/support/mfa";
import {
  enrolOnSettings,
  factorItem,
  factorList,
  fillSetUpPassword,
  SETTINGS_FACTOR_ADDED,
  SETTINGS_FACTOR_REMOVED,
  WRONG_CODE,
} from "@e2e/support/settings";
import { expect, randomIp, test } from "@e2e/support/test";
import { supabaseEnv } from "@e2e/support/clients";
import { alertIn, fillLogin } from "@e2e/support/users";
import { createClient } from "@supabase/supabase-js";

// Ticket #112 (spec #104: US1, US3, US9, D1, D6, D10, U1, U4; ADR 0050 decision 6): the /settings
// page's two-factor forms. Locked test (ADR 0049): it fails on main, where /settings does not
// exist, and the implementation PR moves it to e2e/ unchanged. The owner part (US5) is in
// owner-mfa-required.spec.ts.
//
// The contract these tests pin (also in the PR description):
// - /settings (protected, a form page): h1 "Settings"; the signed-in email as text; link "Change
//   password" to /reset; h2 "Two-factor sign-in".
// - Setting up: field "Name of this authenticator" (default "Authenticator") and button "Set up
//   two-factor sign-in" (with a factor already, "Add another authenticator"). The answer shows an
//   <img> with alt "QR code for your authenticator app", the secret as text in a read-only field
//   labelled "Secret key", the field "Code from your authenticator app" and the button "Turn on".
//   A wrong code answers [role=alert] "That code is wrong. Try again." and keeps the QR, the
//   secret and the code field (the same factor). A right code verifies the factor, the session
//   becomes AAL2 and the page says (role=status) "Two-factor sign-in is on."
// - The factors are a list (aria-label "Authenticators"), one item per verified factor, with the
//   friendly name as its aria-label. Each item has the field "Code from this authenticator" and the button "Remove".
//   Removing needs a right code of that factor first (wrong or empty: [role=alert] "That code is
//   wrong. Try again."); then the page says "Authenticator removed." and the session is refreshed.


test("settings shows the email and a link to change the password, and enrolling makes the session AAL2", async ({
  browser,
  page,
}) => {
  const user = await confirmedUser(browser, "settings-enrol");
  await page.goto("/login");
  await fillLogin(page, user.email, user.password);
  await expect(page).toHaveURL(/\/w$/);
  expect(await aalOf(page.context())).toBe("aal1");

  // The workspaces page links to Settings.
  await page.getByRole("link", { name: "Settings", exact: true }).click();
  await expect(page).toHaveURL((u) => u.pathname === "/settings");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Settings");
  await expect(page.getByText(user.email).first()).toBeVisible();
  await expect(page.getByRole("link", { name: "Change password" })).toHaveAttribute("href", "/reset");
  await expect(page.getByRole("heading", { level: 2, name: "Two-factor sign-in" })).toBeVisible();
  await expect(factorList(page).getByRole("listitem")).toHaveCount(0);

  // Wrong code first: refused, nothing turned on.
  await page.getByLabel("Name of this authenticator").fill("Phone");
  await fillSetUpPassword(page, user.password);
  await page.getByRole("button", { name: "Set up two-factor sign-in" }).click();
  const qr = page.getByRole("img", { name: "QR code for your authenticator app" });
  await expect(qr).toBeVisible();
  expect(await qr.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0), "the QR image loaded").toBe(true);
  const secret = (await page.getByLabel("Secret key").inputValue()).replace(/\s/g, "");
  expect(secret).toMatch(/^[A-Z2-7]{16,}$/);
  const phone = new Authenticator("from-settings", secret, "Phone");
  await page.getByLabel("Code from your authenticator app").fill(phone.wrong());
  await page.getByRole("button", { name: "Turn on" }).click();
  await expect(alertIn(page)).toHaveText(WRONG_CODE);
  expect(await aalOf(page.context())).toBe("aal1");

  // The right code from the same secret: on, and the session is AAL2 at once.
  await page.getByLabel("Code from your authenticator app").fill(phone.next());
  await page.getByRole("button", { name: "Turn on" }).click();
  await expect(page.getByRole("status")).toHaveText(SETTINGS_FACTOR_ADDED);
  await expect(factorItem(page, "Phone")).toBeVisible();
  expect(await aalOf(page.context())).toBe("aal2");

  // It is really on: a new login is asked for a code, and the secret shown gives it.
  await page.goto("/w");
  await page.getByRole("button", { name: "Log out" }).click();
  // Wait for the logout to finish: a goto now would cancel its post and keep the session.
  await expect(page).toHaveURL(/signed-out/);
  await logInToChallenge(page, user);
  await submitCode(page, phone.next());
  await expect(page).toHaveURL(/\/w$/);
  expect(await aalOf(page.context())).toBe("aal2");
});

test("removing a factor asks for its code first, and Supabase's own unenroll at AAL1 is refused (U4)", async ({
  browser,
  page,
}) => {
  const user = await enrolledUser(browser, "settings-remove");

  // U4: a password session (AAL1) of a user with a verified factor can't unenroll it directly.
  const { url, key } = supabaseEnv();
  const direct = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  const signedIn = await direct.auth.signInWithPassword(user);
  expect(signedIn.error, "password sign-in").toBeNull();
  expect(aalOfToken(signedIn.data.session!.access_token)).toBe("aal1");
  const refused = await direct.auth.mfa.unenroll({ factorId: user.factor.factorId });
  expect(refused.error, "unenroll at AAL1").not.toBeNull();
  expect(refused.data).toBeNull();

  await logInToChallenge(page, user);
  await submitCode(page, user.factor.next());
  await expect(page).toHaveURL(/\/w$/);
  await page.goto("/settings");
  const phone = factorItem(page, "Phone");
  await expect(phone).toBeVisible();

  // No code, then a wrong code: both refused, the factor stays.
  await phone.locator("form").evaluate((f: HTMLFormElement) => (f.noValidate = true));
  await phone.getByRole("button", { name: "Remove" }).click();
  await expect(alertIn(page)).toHaveText(WRONG_CODE);
  await expect(factorItem(page, "Phone")).toBeVisible();
  await factorItem(page, "Phone").getByLabel("Code from this authenticator").fill(user.factor.wrong());
  await factorItem(page, "Phone").getByRole("button", { name: "Remove" }).click();
  await expect(alertIn(page)).toHaveText(WRONG_CODE);
  await page.reload();
  await expect(factorItem(page, "Phone")).toBeVisible();

  // The right code removes it, and the session drops to AAL1 at once (ADR 0050 decision 6).
  await factorItem(page, "Phone").getByLabel("Code from this authenticator").fill(user.factor.next());
  await factorItem(page, "Phone").getByRole("button", { name: "Remove" }).click();
  await expect(page.getByRole("status")).toHaveText(SETTINGS_FACTOR_REMOVED);
  await expect(factorList(page).getByRole("listitem")).toHaveCount(0);
  expect(await aalOf(page.context())).toBe("aal1");

  // Really gone: a new login goes straight to /w with no challenge.
  const other = await browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": randomIp() } });
  const otherPage = await other.newPage();
  await otherPage.goto("/login");
  await fillLogin(otherPage, user.email, user.password);
  await expect(otherPage).toHaveURL(/\/w$/);
  await other.close();
});

test("a second factor can be added, and either one passes /mfa", async ({ browser, page }) => {
  const user = await enrolledUser(browser, "settings-two", "Phone");
  await logInToChallenge(page, user);
  await submitCode(page, user.factor.next());
  await expect(page).toHaveURL(/\/w$/);

  const backup = await enrolOnSettings(page, "Backup", user.password, { first: false });
  await expect(factorList(page).getByRole("listitem")).toHaveCount(2);
  await expect(factorItem(page, "Phone")).toBeVisible();
  expect(await aalOf(page.context())).toBe("aal2");

  // Each of the two gets a new session past the challenge.
  for (const [name, authenticator] of [
    ["Backup", backup],
    ["Phone", user.factor],
  ] as const) {
    const context = await browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": randomIp() } });
    const other = await context.newPage();
    await logInToChallenge(other, user);
    await other.getByRole("group", { name: "Authenticator" }).getByRole("radio", { name, exact: true }).check();
    await submitCode(other, authenticator.next());
    await expect(other, `${name} passes /mfa`).toHaveURL(/\/w$/);
    expect(await aalOf(context)).toBe("aal2");
    await context.close();
  }
});

test("a password change at AAL1 with a factor is refused, and works after the code (U1)", async ({ browser, page }) => {
  // U1 (unverified): what GoTrue answers when an AAL1 session of a user with a verified factor
  // changes its password. Expected here: refused (Supabase Auth asks for AAL2), the password
  // unchanged, an alert on the form. If the measured answer is "allowed", this test fails and the
  // spec and M4.md are updated with the measurement (ticket #112, AC5).
  const user = await enrolledUser(browser, "settings-password");
  await logInToChallenge(page, user);
  await page.goto("/reset");
  const save = page.getByRole("button", { name: "Save new password" });
  const changed = `${user.password}-new`;
  await page.getByLabel("Current password").fill(user.password);
  await page.getByLabel(/^New password/).fill(changed);
  await save.click();
  await expect(alertIn(page)).toBeVisible();
  await expect(page).toHaveURL((u) => u.pathname === "/reset");

  // The old password still signs in; the new one does not.
  const { url, key } = supabaseEnv();
  const direct = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  expect((await direct.auth.signInWithPassword({ email: user.email, password: changed })).error, "new password").not.toBeNull();
  expect((await direct.auth.signInWithPassword(user)).error, "old password").toBeNull();

  // After the code the same form changes it.
  await page.goto("/w");
  await submitCode(page, user.factor.next());
  await expect(page).toHaveURL(/\/w$/);
  await page.goto("/reset");
  await page.getByLabel("Current password").fill(user.password);
  await page.getByLabel(/^New password/).fill(changed);
  await save.click();
  await expect(page).toHaveURL(/\/w\?notice=password-changed$/);
  expect((await direct.auth.signInWithPassword({ email: user.email, password: changed })).error, "new password").toBeNull();
});

test.describe("without JavaScript", () => {
  test.use({ javaScriptEnabled: false });

  test("settings shows the email and link, enrols with the QR and secret, and removes the factor", async ({
    browser,
    page,
  }) => {
    const user = await confirmedUser(browser, "settings-nojs");
    await page.goto("/login");
    await fillLogin(page, user.email, user.password);
    await expect(page).toHaveURL(/\/w$/);

    await page.goto("/settings");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Settings");
    await expect(page.getByText(user.email).first()).toBeVisible();
    await expect(page.getByRole("link", { name: "Change password" })).toHaveAttribute("href", "/reset");

    // A plain form post answers with the QR image, the secret and the code form.
    await page.getByLabel("Name of this authenticator").fill("Phone");
    await fillSetUpPassword(page, user.password);
    await page.getByRole("button", { name: "Set up two-factor sign-in" }).click();
    await expect(page.getByRole("img", { name: "QR code for your authenticator app" })).toBeVisible();
    const secret = (await page.getByLabel("Secret key").inputValue()).replace(/\s/g, "");
    expect(secret).toMatch(/^[A-Z2-7]{16,}$/);
    const phone = new Authenticator("from-settings", secret, "Phone");
    await page.getByLabel("Code from your authenticator app").fill(phone.next());
    await page.getByRole("button", { name: "Turn on" }).click();
    await expect(page.getByRole("status")).toHaveText(SETTINGS_FACTOR_ADDED);
    await expect(factorItem(page, "Phone")).toBeVisible();
    expect(await aalOf(page.context())).toBe("aal2");

    await factorItem(page, "Phone").getByLabel("Code from this authenticator").fill(phone.next());
    await factorItem(page, "Phone").getByRole("button", { name: "Remove" }).click();
    await expect(page.getByRole("status")).toHaveText(SETTINGS_FACTOR_REMOVED);
    await expect(factorList(page).getByRole("listitem")).toHaveCount(0);
    expect(await aalOf(page.context())).toBe("aal1");
  });
});

