import { startFailingRest, type FailingRest } from "@e2e/support/failing-rest";
import { openProject } from "@e2e/support/files";
import { enrolledUser, logInToChallenge } from "@e2e/support/mfa";
import { expect, test } from "@e2e/support/test";
import { startUnavailableApp, type UnavailableApp } from "@e2e/support/unavailable-app";
import { signUpAndConfirm } from "@e2e/support/users";
import { createProject, createWorkspace, joinAsClient, logInAsAdmin, uniqueName } from "@e2e/support/workspaces";

// Issue #265 (spec #260 D5): a page whose query fails shows Porchlet's own error page, page titles
// name the workspace and the project, and every signed-in page has "Log out" (ASVS 5.0.0 7.4.4).
// The failing query belongs to a second app server whose Supabase answers reads of `projects` with
// 403 / 42501 (e2e/support/failing-rest.ts); the shared stack is untouched.

let rest: FailingRest;
let app: UnavailableApp;
test.beforeAll(async () => {
  test.setTimeout(90_000);
  rest = await startFailingRest("projects");
  app = await startUnavailableApp(rest.url);
});
test.afterAll(async () => {
  await app?.stop();
  await rest?.stop();
});

test("a failed query shows Porchlet's error page, with nothing blocked by the CSP", async ({ browser, page, context }) => {
  const owner = await browser.newContext();
  const ownerPage = await owner.newPage();
  await logInAsAdmin(ownerPage);
  const wid = await createWorkspace(ownerPage, uniqueName("Broken"));
  await createProject(ownerPage, "Launch");
  const project = await openProject(ownerPage, wid, "Launch");
  await owner.close();
  await signUpAndConfirm(page, "error-page");
  await joinAsClient(context, wid);

  await page.addInitScript(() => {
    const w = window as unknown as { blocked: string[] };
    w.blocked = [];
    document.addEventListener("securitypolicyviolation", (e) => w.blocked.push(`${e.effectiveDirective} ${e.blockedURI}`));
  });
  for (const path of [`/w/${wid}`, project]) {
    await page.goto(`${app.url}${path}`);
    const main = page.locator("main:visible");
    await expect(main.getByRole("heading", { level: 1 }), path).toHaveText("Something went wrong");
    await expect(main.getByRole("button", { name: "Try again" })).toBeVisible();
    await expect(main.getByRole("link", { name: "Go to the home page" })).toHaveAttribute("href", "/");
    await expect(page).toHaveTitle("Something went wrong · Porchlet");
    // Nothing about the cause: no table, code or address.
    const text = await main.innerText();
    for (const detail of ["42501", "permission", "projects", "127.0.0.1"]) expect(text).not.toContain(detail);
    expect(await page.evaluate(() => (window as unknown as { blocked: string[] }).blocked), path).toEqual([]);
  }
});

test("the workspace and project pages' titles name them", async ({ page }) => {
  await logInAsAdmin(page);
  const name = uniqueName("Titled");
  const wid = await createWorkspace(page, name);
  await createProject(page, "Launch");
  await page.goto(`/w/${wid}`);
  await expect(page).toHaveTitle(`${name} · Porchlet`);
  await openProject(page, wid, "Launch");
  await expect(page).toHaveTitle(`Launch · ${name} · Porchlet`);
  // A workspace that doesn't exist, or isn't the visitor's, says nothing in its title either.
  await page.goto("/w/00000000-0000-4000-8000-000000000000");
  await expect(page).toHaveTitle("Page not found · Porchlet");
});

test("every signed-in page has a Log out button that signs out", async ({ page }) => {
  await logInAsAdmin(page);
  const wid = await createWorkspace(page, uniqueName("Leave"));
  await createProject(page, "Launch");
  const project = await openProject(page, wid, "Launch");
  for (const path of ["/w", "/settings", `/w/${wid}`, "/invite", `/invite?token=${"a".repeat(64)}`, project]) {
    await page.goto(path);
    await expect(page.locator("body").getByRole("button", { name: "Log out" }), path).toHaveCount(1);
  }
  await page.getByRole("button", { name: "Log out" }).click();
  await expect(page).toHaveURL(/\/login\?notice=signed-out/);
  await page.goto(project);
  await expect(page).toHaveURL(/\/login\?next=/);
});

test("someone without their authenticator can log out at the code step", async ({ browser, page }) => {
  const user = await enrolledUser(browser, "leave-mfa");
  await logInToChallenge(page, user);
  await page.getByRole("button", { name: "Log out" }).click();
  await expect(page).toHaveURL(/\/login\?notice=signed-out/);
});
