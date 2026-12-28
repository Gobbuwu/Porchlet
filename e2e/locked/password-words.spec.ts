import { expect, test } from "@e2e/support/test";
import { alertIn, chooseFirstPassword, confirmFromEmail, newUser, signUp } from "@e2e/support/users";

// Issue #270 (ASVS 5.0.0 6.1.2, 6.2.11): a new password can't hold the product's name or the name in
// the account's own email address. Both are the first words a guesser tries.
const REFUSED = "Choose a password that doesn't contain “Porchlet” or the first part of your email address.";

test("a new password can't contain the product's name or the account's email name", async ({ page }) => {
  const user = newUser("words");
  await signUp(page, user.email);
  await confirmFromEmail(page, user.email);
  const name = user.email.split("@")[0];
  for (const password of ["my-PorchLet-2026", `x9-${name.toUpperCase()}`]) {
    await page.getByLabel(/^New password/).fill(password);
    await page.getByRole("button", { name: "Save new password" }).click();
    await expect(alertIn(page)).toHaveText(REFUSED);
    await page.goto("/reset");
  }
  await chooseFirstPassword(page, user.password);
});
