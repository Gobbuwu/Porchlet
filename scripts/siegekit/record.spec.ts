// Records what SiegeKit's access-control checks replay (docs/siegekit-schedule.md), run by run.sh:
//   SK_OUT=<dir> npx playwright test -c scripts/siegekit/playwright.config.ts
// Writes: a.har (every change the pages offer an owner, as account A), session-b.txt, session-c.txt
// and session-code.txt ("Cookie: ..." lines for SIEGEKIT_SESSION_B, _C and _CODE), login.json (an
// account SiegeKit may lock, with its password), accounts.json (emails and ids, no passwords).
// Local stack only.
// A = the instance admin from .env.e2e-admin, owner of workspace X.
// B = a client of X (shares X with A: tests the client-vs-owner boundary).
// C = an outsider: a confirmed account in no workspace.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { BrowserContext, Locator, Page } from "@playwright/test";
import { anyButton, confirmStep, pressAndConfirm } from "../../e2e/support/confirm";
import { png } from "../../e2e/support/png";
import { confirmedUser, enrolledUser } from "../../e2e/support/mfa";
import { openEdit, openSection } from "../../e2e/support/workspace-pages";
import { expect, randomIp, test, waitForHydration } from "../../e2e/support/test";
import { fillLogin, signUpAndConfirm, newUser, isAuthCookie } from "../../e2e/support/users";
import { createProject, createWorkspace, logInAsAdmin, projectItem, uniqueName } from "../../e2e/support/workspaces";
import { fileItem, openProject, upload } from "../../e2e/support/files";
import { HAS_ACCOUNT, EMAILED, inviteFromPage, openInvitations, memberItems } from "../../e2e/support/invites";

// No default: a fixed path in the shared temp directory could be made in advance by another local
// user (CodeQL js/insecure-temporary-file). run.sh passes a directory only its user can read.
const OUT = process.env.SK_OUT ?? "";
const SITE = "http://127.0.0.1:3000";

type Har = { log: { entries: { request: { method: string; url: string } }[] } };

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

test("record the HAR as A", async ({ browser, page: bPage, context: bContext }) => {
  test.setTimeout(180_000);
  if (!OUT) throw new Error("set SK_OUT to an output directory (scripts/siegekit/run.sh does)");
  mkdirSync(OUT, { recursive: true, mode: 0o700 });

  // B and C sign up through the UI (not recorded).
  const b = await signUpAndConfirm(bPage, "sk-b");
  const cContext = await browser.newContext({ baseURL: SITE });
  const cPage = await cContext.newPage();
  const c = await signUpAndConfirm(cPage, "sk-c");
  // D: another existing account, invited then removed by A.
  const dContext = await browser.newContext({ baseURL: SITE });
  const dPage = await dContext.newPage();
  const d = await signUpAndConfirm(dPage, "sk-d");
  // E: an address with no account: invited (email path), then withdrawn.
  const e = newUser("sk-e");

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
  const xName = uniqueName("SK X");
  const x = await createWorkspace(a, xName);
  await waitForHydration(a);
  await createProject(a, "SK project one");
  await waitForHydration(a);
  await createProject(a, "SK project two");

  // Rename, archive, restore project one.
  await waitForHydration(a);
  const one = projectItem(a, "SK project one");
  await openEdit(one);
  await one.getByLabel("New name").fill("SK project one renamed");
  await one.getByRole("button", { name: "Rename" }).click();
  await expect(a.getByRole("status")).toHaveText("Project renamed.");
  await openEdit(projectItem(a, "SK project one renamed"));
  await projectItem(a, "SK project one renamed").getByRole("button", { name: "Archive" }).click();
  await expect(a.getByRole("status")).toHaveText(/archived/i);
  await submit(a, a.getByRole("list", { name: "Archived projects" }).getByRole("listitem", { name: "SK project one renamed" }), "Restore");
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
  await a.goto(`/w/${x}/people`);
  await submit(a, openInvitations(a).filter({ hasText: e.email }), "Withdraw invitation");
  await expect(a.getByRole("status")).toHaveText(/withdrawn/i);
  await submit(a, memberItems(a).filter({ hasText: d.email }), "Remove from workspace");
  await expect(a.getByRole("status")).toHaveText(/removed/i);

  // Files: upload a deliverable and a second file, delete the second, download the first.
  await openProject(a, x, "SK project two");
  await waitForHydration(a);
  await upload(a, "design.pdf", "application/pdf", Buffer.from("%PDF-1.4\n% deliverable\n"));
  await expect(a.getByRole("status")).toHaveText("File uploaded.");
  await waitForHydration(a);
  await upload(a, "scratch.txt", "text/plain", Buffer.from("scratch\n"));
  await expect(fileItem(a, "scratch.txt").getByRole("link", { name: "Download" })).toBeVisible();
  await submit(a, fileItem(a, "scratch.txt"), "Delete");
  await expect(fileItem(a, "scratch.txt")).toHaveCount(0);
  // A preview picture on the PDF, replaced by nothing, then one that stays.
  const pdf = fileItem(a, "design.pdf");
  const addPicture = async () => {
    await waitForHydration(a);
    await pdf.getByLabel("Preview picture").setInputFiles({ name: "front.png", mimeType: "image/png", buffer: png(600, 400) });
    await pdf.getByRole("button", { name: "Add preview picture" }).click();
    await expect(pdf.getByRole("img", { name: "Picture of design.pdf" })).toBeVisible();
  };
  await addPicture();
  await submit(a, pdf, "Remove preview picture");
  await expect(pdf.getByRole("figure", { name: "Cover of design.pdf" })).toBeVisible();
  await addPicture();
  const pictureHref = await pdf.getByRole("img", { name: "Picture of design.pdf" }).getAttribute("src");
  // A fetch from the page, so the download route's GET is in the HAR (SiegeKit replays it as B and C).
  const href = await fileItem(a, "design.pdf").getByRole("link", { name: "Download" }).getAttribute("href");
  for (const u of [href, pictureHref]) expect(await a.evaluate(async (to) => (await fetch(to)).status, u!)).toBe(200);
  const projectPath = new URL(a.url()).pathname;

  // The workspace's own name, a second workspace made and deleted, and A's display name.
  await a.goto(`/w/${x}/settings`);
  const settings = a.getByRole("region", { name: "Workspace settings" });
  await settings.getByLabel("Workspace name", { exact: true }).fill(`${xName} renamed`);
  await submit(a, settings, "Rename workspace");
  await expect(a.getByRole("status")).toHaveText("Workspace renamed.");
  const yName = uniqueName("SK Y");
  const y = await createWorkspace(a, yName);
  await openSection(a, "Settings");
  await waitForHydration(a);
  const step = confirmStep(settings, "Delete workspace");
  await step.locator("summary").click();
  await step.getByLabel("Type the workspace name to delete it").fill(yName);
  await anyButton(settings, "Delete workspace").click();
  await expect(a).toHaveURL(/\/w\?notice=workspace-deleted$/);
  await a.goto("/settings");
  await waitForHydration(a);
  await a.getByRole("textbox", { name: "Display name" }).fill("SK Owner");
  await a.getByRole("button", { name: "Save display name" }).click();
  await expect(a.getByRole("status")).toHaveText("Display name saved.");

  // Read pages again as A.
  for (const path of ["/w", `/w/${x}`, projectPath, `/w/${x}/settings`, `/w/${x}/people`]) await a.goto(path);
  await expect(memberItems(a).filter({ hasText: b.email })).toHaveCount(1);
  await aContext.close(); // writes the HAR; A is not logged out, so its session stays valid.

  // For login-throttle and code-limit: one account they may lock, and one waiting at /mfa.
  const locked = await confirmedUser(browser, "sk-login");
  const coded = await enrolledUser(browser, "sk-code");
  const codeContext = await browser.newContext({ baseURL: SITE, extraHTTPHeaders: { "x-forwarded-for": randomIp() } });
  const codePage = await codeContext.newPage();
  await codePage.goto("/login");
  await fillLogin(codePage, coded.email, coded.password);
  await expect(codePage).toHaveURL(/\/mfa/);
  writeFileSync(join(OUT, "session-code.txt"), (await cookieHeader(codeContext)) + "\n", { mode: 0o600 });
  writeFileSync(join(OUT, "login.json"), JSON.stringify({ email: locked.email, password: locked.password }) + "\n", { mode: 0o600 });

  // What was recorded, so a page that gained a form can't be left out unseen.
  const entries = (JSON.parse(readFileSync(har, "utf8")) as Har).log.entries.map((x) => x.request);
  const writes = entries.filter((r) => r.method !== "GET" && r.method !== "HEAD");
  console.log(`recorded ${entries.length} requests, ${writes.length} of them changes:`);
  for (const r of writes) console.log(`  ${r.method} ${new URL(r.url).pathname}`);

  writeFileSync(join(OUT, "session-b.txt"), (await cookieHeader(bContext)) + "\n", { mode: 0o600 });
  writeFileSync(join(OUT, "session-c.txt"), (await cookieHeader(cContext)) + "\n", { mode: 0o600 });
  writeFileSync(
    join(OUT, "accounts.json"),
    JSON.stringify({ a: admin.email, b: b.email, c: c.email, d: d.email, e: e.email, workspaceX: x, deletedWorkspace: y, projectPath, downloadPath: href }, null, 2) + "\n",
  );
});
