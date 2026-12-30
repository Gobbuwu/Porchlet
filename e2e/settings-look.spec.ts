import { expect, test } from "@e2e/support/test";
import { fillLogin, signUpAndConfirm } from "@e2e/support/users";

// Ticket #307 (spec #299: D20, "settings sit in bordered cards"; US9 phone). Locked test (ADR 0049).
test("each part of /settings is a bordered card, and a phone does not scroll sideways", async ({ page }) => {
  const user = await signUpAndConfirm(page, "settings-look");
  await page.goto("/login");
  if (new URL(page.url()).pathname === "/login") await fillLogin(page, user.email, user.password);
  await expect(page).toHaveURL(/\/w$/);
  await page.setViewportSize({ width: 390, height: 760 });
  await page.goto("/settings");

  for (const name of ["Display name", "Two-factor sign-in", "Where you're signed in", "Delete account"]) {
    const card = page.getByRole("region", { name });
    await expect(card).toHaveCSS("border-top-width", "1px");
    await expect(card).toHaveCSS("border-top-style", "solid");
    await expect(card).toHaveCSS("background-color", "rgb(20, 17, 14)");
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
