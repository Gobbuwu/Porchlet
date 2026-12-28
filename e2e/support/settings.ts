import { expect, type Page } from "@playwright/test";
import { Authenticator } from "./mfa";

// What the settings specs (ticket #112) share: the /settings page's two-factor forms, as the page
// shows them (labels and texts are the UI contract in the test-only PR's description).

export const SETTINGS_FACTOR_ADDED = "Two-factor sign-in is on.";
export const SETTINGS_FACTOR_REMOVED = "Authenticator removed.";
export const MFA_REQUIRED = "Turn on two-factor sign-in in Settings to do this.";
export const WRONG_CODE = "That code is wrong. Try again.";

export const factorList = (page: Page) => page.getByRole("list", { name: "Authenticators" });
export const factorItem = (page: Page, name: string) =>
  factorList(page).getByRole("listitem", { name, exact: true });

/** The current password that setting up an authenticator asks for (ADR 0069). */
export const fillSetUpPassword = (page: Page, password: string) =>
  page.getByRole("region", { name: "Two-factor sign-in" }).getByLabel("Current password").fill(password);

/**
 * Starts enrolment on /settings (named `name`), checks what the page shows, and confirms it with a
 * code from the secret it shows. Ends on /settings with the notice. The first code of the new
 * authenticator is the one used here, so its `next()` continues from the second.
 */
export async function enrolOnSettings(page: Page, name: string, password: string, { first }: { first: boolean }): Promise<Authenticator> {
  await page.goto("/settings");
  await page.getByLabel("Name of this authenticator").fill(name);
  await fillSetUpPassword(page, password);
  await page.getByRole("button", { name: first ? "Set up two-factor sign-in" : "Add another authenticator" }).click();

  // The QR image has loaded (a data: image), and the secret is there as text, for apps that can't scan.
  const qr = page.getByRole("img", { name: "QR code for your authenticator app" });
  await expect(qr).toBeVisible();
  expect(await qr.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0), "the QR image loaded").toBe(true);
  const secret = (await page.getByLabel("Secret key").inputValue()).replace(/\s/g, "");
  expect(secret).toMatch(/^[A-Z2-7]{16,}$/);

  const authenticator = new Authenticator("from-settings", secret, name);
  await page.getByLabel("Code from your authenticator app").fill(authenticator.next());
  await page.getByRole("button", { name: "Turn on" }).click();
  await expect(page.getByRole("status")).toHaveText(SETTINGS_FACTOR_ADDED);
  await expect(factorItem(page, name)).toBeVisible();
  return authenticator;
}
