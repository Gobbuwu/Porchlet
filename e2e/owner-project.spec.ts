import type { Browser, BrowserContext, Page } from "@playwright/test";
import { userClient } from "@e2e/support/clients";
import { fileItem, openProject, upload } from "@e2e/support/files";
import { enrolledUser, logInToChallenge, submitCode } from "@e2e/support/mfa";
import { literal, query } from "@e2e/support/pg-wire";
import { png } from "@e2e/support/png";
import { expect, test } from "@e2e/support/test";
import { signUpAndConfirm } from "@e2e/support/users";
import { createProject, createWorkspace, addMember, joinAsClient, logInAsAdmin, uniqueName } from "@e2e/support/workspaces";

// M7 issue #304, spec #299 US5, US6, D7, D12: the owner's project page.
// UI contract:
//   - each stored deliverable of an active project has, for its owner, a list "Decisions" with one
//     item per client of the workspace: "Waiting for <email>" while they haven't answered, else
//     "<email>: Approved" or "<email>: Changes requested" with the comment in quotes;
//   - an archived project waits for nobody;
//   - a file's picture or cover is small on this page: at most 240 px wide, so that several files
//     fit on a screen, and nothing scrolls sideways at 390 px.

type Setup = { wid: string; path: string; state: Awaited<ReturnType<BrowserContext["storageState"]>> };

/** A workspace and project; `page` is signed in as an owner of its own (the upload cap is per
 * account) and is on the project's page. */
async function setUp(browser: Browser, page: Page, tag: string): Promise<Setup> {
  const admin = await browser.newContext();
  const adminPage = await admin.newPage();
  await logInAsAdmin(adminPage);
  const wid = await createWorkspace(adminPage, uniqueName(tag));
  await createProject(adminPage, "Launch");
  await admin.close();

  const owner = await enrolledUser(browser, "project-owner");
  await logInToChallenge(page, owner);
  await submitCode(page, owner.factor.next());
  await expect(page).toHaveURL(/\/w$/);
  await addMember(page.context(), wid, "owner");
  const path = await openProject(page, wid, "Launch");
  return { wid, path, state: await page.context().storageState() };
}

async function newClient(browser: Browser, wid: string) {
  const context = await browser.newContext();
  const { email } = await signUpAndConfirm(await context.newPage(), "project-client");
  await joinAsClient(context, wid);
  return { context, email };
}

async function answer(client: BrowserContext, file: string, decision: "approved" | "changes_requested", comment: string | null) {
  const supabase = await userClient(client);
  const found = await supabase.from("files").select("id").eq("name", file).single();
  expect(found.status, JSON.stringify(found.error)).toBe(200);
  const res = await supabase.rpc("set_approval", { p_file_id: (found.data as { id: string }).id, p_decision: decision, p_comment: comment });
  expect(res.error).toBeNull();
}

const states = (page: Page, file: string) => fileItem(page, file).getByRole("list", { name: "Decisions" }).getByRole("listitem");

async function pictureWidth(page: Page, file: string, role: "img" | "figure") {
  const name = role === "img" ? `Picture of ${file}` : `Cover of ${file}`;
  const box = await fileItem(page, file).getByRole(role, { name }).boundingBox();
  return box!.width;
}

const sideways = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

test("each deliverable says what every client answered, or that it waits for them", async ({ browser, page }) => {
  const { wid, path } = await setUp(browser, page, "Owner states");
  await upload(page, "brief.pdf", "application/pdf", Buffer.from("%PDF-1.4\n"));
  await expect(fileItem(page, "brief.pdf")).toBeVisible();
  await expect(states(page, "brief.pdf")).toHaveCount(0);

  const first = await newClient(browser, wid);
  const second = await newClient(browser, wid);
  await page.goto(path);
  await expect(states(page, "brief.pdf")).toHaveText([`Waiting for ${first.email}`, `Waiting for ${second.email}`]);

  await answer(first.context, "brief.pdf", "changes_requested", "Bigger logo");
  await page.goto(path);
  await expect(states(page, "brief.pdf")).toHaveText([
    `${first.email}: Changes requested “Bigger logo”`,
    `Waiting for ${second.email}`,
  ]);

  await answer(second.context, "brief.pdf", "approved", null);
  await page.goto(path);
  await expect(states(page, "brief.pdf")).toHaveText([
    `${first.email}: Changes requested “Bigger logo”`,
    `${second.email}: Approved`,
  ]);

  // A client's own page says nothing about who else is still to answer.
  await upload(page, "second.pdf", "application/pdf", Buffer.from("%PDF-1.4\n"));
  await expect(states(page, "second.pdf")).toHaveCount(2);
  const clientPage = await first.context.newPage();
  await clientPage.goto(path);
  await expect(clientPage.getByRole("heading", { level: 1 })).toHaveText("Launch");
  await expect(clientPage.getByText(/Waiting for /)).toHaveCount(0);

  await query(`update public.projects set status = 'archived' where workspace_id = ${literal(wid)}`);
  await page.goto(path);
  await expect(states(page, "brief.pdf")).toHaveCount(2);
  await expect(page.getByText(/Waiting for /)).toHaveCount(0);
  await first.context.close();
  await second.context.close();
});

test("without JavaScript an owner adds, removes and replaces a preview on a page of small pictures", async ({
  browser,
  page,
}) => {
  const { path, state } = await setUp(browser, page, "Owner previews");
  const owner = await browser.newContext({ javaScriptEnabled: false, storageState: state });
  const plain = await owner.newPage();
  await plain.goto(path);
  await upload(plain, "brief.pdf", "application/pdf", Buffer.from("%PDF-1.4\n"));
  // On a busy machine the click returns before its POST is sent; the next file would go to the old page.
  await expect(fileItem(plain, "brief.pdf")).toBeVisible();
  await upload(plain, "shot.png", "image/png", png(1200, 900));
  await expect(fileItem(plain, "shot.png")).toBeVisible();

  const item = fileItem(plain, "brief.pdf");
  const add = async (name: string) => {
    await item.getByLabel("Preview picture").setInputFiles({ name, mimeType: "image/png", buffer: png(900, 600) });
    await item.getByRole("button", { name: "Add preview picture" }).click();
    await expect(item.getByRole("img", { name: "Picture of brief.pdf" })).toBeVisible();
  };
  await add("front.png");
  const before = await item.getByRole("img", { name: "Picture of brief.pdf" }).getAttribute("src");
  await item.getByRole("button", { name: "Remove preview picture" }).click();
  await expect(item.getByRole("figure", { name: "Cover of brief.pdf" })).toBeVisible();
  expect(await pictureWidth(plain, "brief.pdf", "figure")).toBeLessThanOrEqual(240);
  await add("other.png");
  expect(await item.getByRole("img", { name: "Picture of brief.pdf" }).getAttribute("src")).not.toBe(before);

  for (const file of ["brief.pdf", "shot.png"]) expect(await pictureWidth(plain, file, "img")).toBeLessThanOrEqual(240);
  await plain.setViewportSize({ width: 390, height: 844 });
  expect(await sideways(plain)).toBeLessThanOrEqual(0);
  await owner.close();
});
