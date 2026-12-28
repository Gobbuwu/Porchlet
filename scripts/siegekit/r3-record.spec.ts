// SiegeKit R3 recorder (docs/milestones/M3.md section 5): R2's recording plus M3's file actions.
// A uploads two files, downloads one and deletes the other. Run by r3-run.sh:
//   R3_OUT=<dir> npx playwright test -c scripts/siegekit/r3.playwright.config.ts
// Writes: a.har (A's recording), session-b.txt and session-c.txt ("Cookie: ..." lines for
// SIEGEKIT_SESSION_B/C), accounts.json (emails and ids, no passwords). Local stack only.
// A = the instance admin from .env.e2e-admin, owner of workspace X.
// B = a client of X (shares X with A: tests the client-vs-owner boundary).
// C = an outsider: a confirmed account in no workspace.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { BrowserContext, Locator, Page } from "@playwright/test";
import { pressAndConfirm } from "../../e2e/support/confirm";
import { expect, test, waitForHydration } from "../../e2e/support/test";
import { signUpAndConfirm, newUser, isAuthCookie } from "../../e2e/support/users";
import { createProject, createWorkspace, logInAsAdmin, projectItem, uniqueName } from "../../e2e/support/workspaces";
import { fileItem, openProject, upload } from "../../e2e/support/files";
import { HAS_ACCOUNT, EMAILED, inviteFromPage, openInvitations, memberItems } from "../../e2e/support/invites";

// No default: a fixed path in the shared temp directory could be made in advance by another local
// user (CodeQL js/insecure-temporary-file). r3-run.sh passes a directory only its user can read.
const OUT = process.env.R3_OUT ?? "";
const SITE = "http://127.0.0.1:3000";

async function cookieHeader(context: BrowserContext) {
  const cookies = (await context.cookies(SITE)).filter((c) => isAuthCookie(c.name));
  expect(cookies.length, "session cookie").toBeGreaterThan(0);
  return "Cookie: " + cookies.map((c) => `${c.name}=${c.value}`).join("; ");
}

async function joinWithLink(page: Page, link: string) {
  await page.goto(link);
  await waitForHydration(page);
  await page.getByRole("button", { name: "Join workspace" }).click();
  await expect(page).toHaveURL(/\/w\/[0-9a-f-]{36}/);
}

async function submit(page: Page, scope: Locator, button: string) {
  await waitForHydration(page);
  await pressAndConfirm(scope, button);
}

test("record R3 HAR as A", async ({ browser, page: bPage, context: bContext }) => {
  test.setTimeout(180_000);
  if (!OUT) throw new Error("set R3_OUT to an output directory (scripts/siegekit/r3-run.sh does)");
  mkdirSync(OUT, { recursive: true, mode: 0o700 });

  // B and C sign up through the UI (not recorded).
  const b = await signUpAndConfirm(bPage, "r3-b");
  const cContext = await browser.newContext({ baseURL: SITE });
  const cPage = await cContext.newPage();
  const c = await signUpAndConfirm(cPage, "r3-c");
  // D: another existing account, invited then removed by A.
  const dContext = await browser.newContext({ baseURL: SITE });
  const dPage = await dContext.newPage();
  const d = await signUpAndConfirm(dPage, "r3-d");
  // E: an address with no account: invited (email path), then withdrawn.
  const e = newUser("r3-e");

  // A logs in outside the recording, so the HAR holds no password.
  const loginContext = await browser.newContext({ baseURL: SITE });
  const loginPage = await loginContext.newPage();
  const admin = await logInAsAdmin(loginPage);
  const state = await loginContext.storageState();
  await loginContext.close();

  const har = join(OUT, "a.har");
  const aContext = await browser.newContext({
    baseURL: SITE,
    storageState: state,
    recordHar: { path: har, mode: "full", content: "embed", urlFilter: /^http:\/\/127\.0\.0\.1:3000\/(?!_next\/static\/)/ },
  });
  const a = await aContext.newPage();

  // Workspace X with two projects.
  await a.goto("/w");
  await waitForHydration(a);
  const xName = uniqueName("R3 X");
  const x = await createWorkspace(a, xName);
  await waitForHydration(a);
  await createProject(a, "R3 project one");
  await waitForHydration(a);
  await createProject(a, "R3 project two");

  // Rename, archive, restore project one.
  await waitForHydration(a);
  const one = projectItem(a, "R3 project one");
  await one.getByLabel("New name").fill("R3 project one renamed");
  await submit(a, one, "Rename");
  await expect(a.getByRole("status")).toHaveText("Project renamed.");
  await submit(a, projectItem(a, "R3 project one renamed"), "Archive");
  await expect(a.getByRole("status")).toHaveText(/archived/i);
  await submit(a, a.getByRole("list", { name: "Archived projects" }).getByRole("listitem", { name: "R3 project one renamed" }), "Restore");
  await expect(a.getByRole("status")).toHaveText(/restored/i);

  // Invites: B and D have accounts (link to copy), E gets an email.
  // Each invite starts from a fresh page, so the previous notice can't satisfy the next check.
  const invite = async (email: string, notice: RegExp) => {
    await a.goto(`/w/${x}`);
    await waitForHydration(a);
    return inviteFromPage(a, email, notice);
  };
  const bLink = await invite(b.email, HAS_ACCOUNT);
  const dLink = await invite(d.email, HAS_ACCOUNT);
  expect(dLink).not.toBe(bLink);
  await invite(e.email, EMAILED);

  await joinWithLink(bPage, bLink);
  await joinWithLink(dPage, dLink);

  // A reloads, withdraws E's invitation and removes D.
  await a.goto(`/w/${x}`);
  await submit(a, openInvitations(a).filter({ hasText: e.email }), "Withdraw invitation");
  await expect(a.getByRole("status")).toHaveText(/withdrawn/i);
  await submit(a, memberItems(a).filter({ hasText: d.email }), "Remove from workspace");
  await expect(a.getByRole("status")).toHaveText(/removed/i);

  // Files: upload a deliverable and a second file, delete the second, download the first.
  await openProject(a, x, "R3 project two");
  await waitForHydration(a);
  await upload(a, "design.pdf", "application/pdf", Buffer.from("%PDF-1.4\n% R3 deliverable\n"));
  await expect(a.getByRole("status")).toHaveText("File uploaded.");
  await waitForHydration(a);
  await upload(a, "scratch.txt", "text/plain", Buffer.from("R3 scratch\n"));
  await expect(fileItem(a, "scratch.txt").getByRole("link", { name: "Download" })).toBeVisible();
  await submit(a, fileItem(a, "scratch.txt"), "Delete");
  await expect(fileItem(a, "scratch.txt")).toHaveCount(0);
  // A fetch from the page, so the download route's GET is in the HAR (SiegeKit replays it as B and C).
  const href = await fileItem(a, "design.pdf").getByRole("link", { name: "Download" }).getAttribute("href");
  expect(await a.evaluate(async (u) => (await fetch(u)).status, href!)).toBe(200);
  const projectPath = new URL(a.url()).pathname;

  // Read pages again as A.
  await a.goto("/w");
  await a.goto(`/w/${x}`);
  await expect(memberItems(a).filter({ hasText: b.email })).toHaveCount(1);
  await aContext.close(); // writes the HAR; A is not logged out, so its session stays valid.

  writeFileSync(join(OUT, "session-b.txt"), (await cookieHeader(bContext)) + "\n", { mode: 0o600 });
  writeFileSync(join(OUT, "session-c.txt"), (await cookieHeader(cContext)) + "\n", { mode: 0o600 });
  writeFileSync(
    join(OUT, "accounts.json"),
    JSON.stringify({ a: admin.email, b: b.email, c: c.email, d: d.email, e: e.email, workspaceX: x, projectPath, downloadPath: href }, null, 2) + "\n",
  );
});
