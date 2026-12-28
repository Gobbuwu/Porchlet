import { expect, test } from "@e2e/support/test";
import { signUpAndConfirm } from "@e2e/support/users";

// ASVS 5.0.0 14.3.1: nothing of a signed-in page is left in the browser after log-out.
test("after log-out, neither the page nor Back holds a signed-in page", async ({ page }) => {
  const user = await signUpAndConfirm(page, "log-out-back");
  await page.goto("/w");
  await page.getByRole("link", { name: "Settings", exact: true }).click();
  await expect(page).toHaveURL(/\/settings$/);
  await expect(page.getByText(user.email).first()).toBeVisible();
  await page.getByRole("button", { name: "Log out" }).click();
  await expect(page).toHaveURL(/\/login\?notice=signed-out/);
  await expect(page.getByRole("button", { name: "Log in" })).toBeVisible();
  await expect(page.getByText(user.email)).toHaveCount(0);

  await page.goBack();
  await expect(page).toHaveURL(/\/login\?next=/);
  await expect(page.getByRole("button", { name: "Log in" })).toBeVisible();
  await expect(page.getByText(user.email)).toHaveCount(0);
});

test("the signed-out address sends only a page load on, whatever other headers the browser leaves out", async ({ request }) => {
  const get = (accept: string) => request.get("/auth/signed-out", { headers: { accept }, maxRedirects: 0 });
  expect((await get("text/x-component")).status()).toBe(204);
  const page = await get("text/html,application/xhtml+xml");
  expect(page.status()).toBe(303);
  expect(page.headers().location).toMatch(/^\/login\?notice=signed-out/);
});
