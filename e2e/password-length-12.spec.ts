import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { publicClient } from "@e2e/support/clients";
import { confirmFromEmail, alertIn, fillLogin, newUser, signUp, signUpAndConfirm } from "@e2e/support/users";
import { expect, test } from "@e2e/support/test";
import { fixedAuthSettings } from "../../src/lib/setup/auth-config";

// M6 #214, spec #195 US19, D21 (ASVS 4.0.3 2.1.1): the minimum password length is 12 characters,
// in the app's own check, in the local Supabase Auth config and in the setup wizard's PATCH value.
// Random letters and digits, so no common-password or breach check can refuse them.
const pw = (length: number) => randomBytes(length).toString("hex").slice(0, length);
const SAVE = "Save new password";

test("sign-up's first password refuses 11 characters and accepts 12", async ({ page }) => {
  const user = newUser("min12-first");
  await signUp(page, user.email);
  await confirmFromEmail(page, user.email);
  const save = page.getByRole("button", { name: SAVE });
  // The browser's length check off, so the server decides.
  await page.locator("form", { has: save }).evaluate((f: HTMLFormElement) => (f.noValidate = true));
  await page.getByLabel(/^New password/).fill(pw(11));
  await save.click();
  await expect(alertIn(page)).toContainText("at least 12 characters");
  await expect(page).not.toHaveURL(/notice=password-changed/);
  const twelve = pw(12);
  await page.getByLabel(/^New password/).fill(twelve);
  await save.click();
  await expect(page).toHaveURL(/\/w\?notice=password-changed$/);
  await page.getByRole("button", { name: "Log out" }).click();
  await fillLogin(page, user.email, twelve);
  await expect(page).toHaveURL(/\/w$/);
});

test("a password change refuses 11 characters and accepts 12", async ({ page }) => {
  const user = await signUpAndConfirm(page, "min12-change");
  // A password session (not an emailed link's) must give its current password (ADR 0023).
  await page.getByRole("button", { name: "Log out" }).click();
  await fillLogin(page, user.email, user.password);
  await expect(page).toHaveURL(/\/w$/);
  await page.goto("/reset");
  const save = page.getByRole("button", { name: SAVE });
  await page.locator("form", { has: save }).evaluate((f: HTMLFormElement) => (f.noValidate = true));
  await page.getByLabel("Current password").fill(user.password);
  await page.getByLabel(/^New password/).fill(pw(11));
  await save.click();
  await expect(alertIn(page)).toContainText("at least 12 characters");
  await expect(page).not.toHaveURL(/notice=password-changed/);
  await page.getByLabel("Current password").fill(user.password);
  await page.getByLabel(/^New password/).fill(pw(12));
  await save.click();
  await expect(page).toHaveURL(/\/w\?notice=password-changed$/);
});

test("local Supabase Auth refuses an 11-character password and accepts a 12-character one", async () => {
  const auth = publicClient().auth;
  const refused = await auth.signUp({ email: newUser("min12-api").email, password: pw(11) });
  expect(refused.error?.code).toBe("weak_password");
  const accepted = await auth.signUp({ email: newUser("min12-api").email, password: pw(12) });
  expect(accepted.error).toBeNull();
});

test("config.toml and the setup wizard's PATCH value both say 12", async () => {
  expect(readFileSync("supabase/config.toml", "utf8")).toMatch(/^minimum_password_length = 12$/m);
  expect(fixedAuthSettings("http://127.0.0.1:3000").password_min_length).toBe(12);
});
