import { openSection } from "@e2e/support/workspace-pages";
import type { Browser, BrowserContext, Page } from "@playwright/test";
import { userClient } from "@e2e/support/clients";
import { fileItem, objectExists, openProject, upload } from "@e2e/support/files";
import { enrolledUser, logInToChallenge, submitCode } from "@e2e/support/mfa";
import { png } from "@e2e/support/png";
import { expect, test } from "@e2e/support/test";
import { signUpAndConfirm } from "@e2e/support/users";
import {
  addMember,
  createProject,
  createWorkspace,
  joinAsClient,
  logInAsAdmin,
  uniqueName,
} from "@e2e/support/workspaces";

// M7 issue #302, spec #299 D6, D7, D8, D21, D23, ADR 0074: images show themselves, an owner adds a
// preview picture to other files, a file without one shows its cover, and the owner's browser makes
// a small copy of each picture for the frames.

type Row = {
  id: string;
  name: string;
  kind: "deliverable" | "upload" | "preview" | "small";
  preview_of: string | null;
  state: string;
  content_type: string;
  size_bytes: number;
  object_path: string;
};

async function rows(context: BrowserContext, workspaceId: string): Promise<Row[]> {
  const res = await (await userClient(context))
    .from("files")
    .select("id,name,kind,preview_of,state,content_type,size_bytes,object_path")
    .eq("workspace_id", workspaceId)
    .order("created_at");
  expect(res.status, JSON.stringify(res.error)).toBe(200);
  return res.data as Row[];
}

const picture = (page: Page, file: string) => fileItem(page, file).getByRole("img", { name: `Picture of ${file}` });
const cover = (page: Page, file: string) => fileItem(page, file).getByRole("figure", { name: `Cover of ${file}` });

/** The picture is in the page from /files/[id], and the browser could draw it. */
async function expectDrawn(page: Page, file: string, id: string) {
  const img = picture(page, file);
  await expect(img).toHaveAttribute("src", `/files/${id}`);
  await img.scrollIntoViewIfNeeded();
  await expect.poll(() => img.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(0);
}

// Each test uploads as an owner of its own: the hourly cap is per account, and the E2E admin's 30
// uploads are shared with every other spec.
async function workspaceWithProject(browser: Browser, page: Page, tag: string) {
  const admin = await browser.newContext();
  const adminPage = await admin.newPage();
  await logInAsAdmin(adminPage);
  const wid = await createWorkspace(adminPage, uniqueName(tag));
  await createProject(adminPage, "Launch");
  await admin.close();

  const owner = await enrolledUser(browser, "pictures-owner");
  await logInToChallenge(page, owner);
  await submitCode(page, owner.factor.next());
  await expect(page).toHaveURL(/\/w$/);
  await addMember(page.context(), wid, "owner");
  await openProject(page, wid, "Launch");
  return wid;
}

async function uploadFile(page: Page, name: string, type: string, bytes: Buffer) {
  await upload(page, name, type, bytes);
  await expect(page.getByRole("status")).toHaveText("File uploaded.");
}

async function addPreview(page: Page, file: string, name: string, type: string, bytes: Buffer) {
  const item = fileItem(page, file);
  await item.getByLabel("Preview picture").setInputFiles({ name, mimeType: type, buffer: bytes });
  await item.getByRole("button", { name: "Add preview picture" }).click();
}

test("an image shows itself and gets one small copy that is stored, small, unlisted and private", async ({
  browser,
  page,
  context,
}) => {
  const owner = await browser.newContext();
  const ownerPage = await owner.newPage();
  const wid = await workspaceWithProject(browser, ownerPage, "Pictures");
  await uploadFile(ownerPage, "shot.png", "image/png", png(1200, 900, { noise: true }));

  await expect.poll(async () => (await rows(owner, wid)).map((r) => [r.kind, r.state])).toEqual([
    ["deliverable", "stored"],
    ["small", "stored"],
  ]);
  const [file, small] = await rows(owner, wid);
  expect(small.preview_of).toBe(file.id);
  expect(["image/webp", "image/jpeg"]).toContain(small.content_type);
  expect(small.size_bytes).toBeLessThanOrEqual(100_000);
  await ownerPage.reload();
  await expect(ownerPage.getByRole("list", { name: "Files" }).getByRole("listitem")).toHaveCount(1);
  await expectDrawn(ownerPage, "shot.png", file.id);

  const drawn = await ownerPage.evaluate(async (url) => {
    const bitmap = await createImageBitmap(await (await fetch(url)).blob());
    return [bitmap.width, bitmap.height];
  }, `/files/${small.id}`);
  expect(drawn[0]).toBeLessThanOrEqual(800);
  expect(drawn[0] / drawn[1]).toBeCloseTo(4 / 3, 1);

  await signUpAndConfirm(page, "pictures-client");
  await joinAsClient(context, wid);
  await openProject(page, wid, "Launch");
  await expectDrawn(page, "shot.png", file.id);
  await expect(page.getByRole("button", { name: "Approve" })).toHaveCount(1);
  for (const id of [file.id, small.id]) {
    const res = await page.request.get(`/files/${id}`);
    expect(res.status()).toBe(200);
    expect(res.headers()["cache-control"]).toBe("no-store");
    expect(res.headers()["content-disposition"]).toContain("attachment");
    expect(res.headers()["content-security-policy"]).toBe("sandbox; default-src 'none'; frame-ancestors 'none'");
    expect(res.headers()["x-content-type-options"]).toBe("nosniff");
  }

  const outsider = await browser.newContext();
  const outsiderPage = await outsider.newPage();
  await signUpAndConfirm(outsiderPage, "pictures-outsider");
  for (const id of [file.id, small.id]) expect((await outsiderPage.request.get(`/files/${id}`)).status()).toBe(404);
  await outsider.close();
  await owner.close();
});

test("an owner adds and removes a preview picture; without one the file shows its cover", async ({
  browser,
  page,
  context,
}) => {
  const owner = await browser.newContext();
  const ownerPage = await owner.newPage();
  const wid = await workspaceWithProject(browser, ownerPage, "Previews");
  await uploadFile(ownerPage, "brief.pdf", "application/pdf", Buffer.from("%PDF-1.4\n"));
  await expect(cover(ownerPage, "brief.pdf")).toContainText("brief.pdf");
  await expect(cover(ownerPage, "brief.pdf")).toContainText("PDF");
  await expect(picture(ownerPage, "brief.pdf")).toHaveCount(0);

  await addPreview(ownerPage, "brief.pdf", "notes.txt", "text/plain", Buffer.from("no"));
  await expect(fileItem(ownerPage, "brief.pdf").getByRole("alert")).toContainText("can't be uploaded");
  await expect(cover(ownerPage, "brief.pdf")).toBeVisible();

  await addPreview(ownerPage, "brief.pdf", "front.png", "image/png", png(900, 600));
  await expect.poll(async () => (await rows(owner, wid)).map((r) => [r.kind, r.state])).toEqual([
    ["deliverable", "stored"],
    ["preview", "stored"],
    ["small", "stored"],
  ]);
  const [file, preview, small] = await rows(owner, wid);
  expect([preview.preview_of, small.preview_of]).toEqual([file.id, preview.id]);
  await ownerPage.reload();
  await expect(ownerPage.getByRole("list", { name: "Files" }).getByRole("listitem")).toHaveCount(1);
  await expectDrawn(ownerPage, "brief.pdf", preview.id);
  await expect(fileItem(ownerPage, "brief.pdf").getByRole("button", { name: "Add preview picture" })).toHaveCount(0);

  await signUpAndConfirm(page, "previews-client");
  await joinAsClient(context, wid);
  await openProject(page, wid, "Launch");
  await expectDrawn(page, "brief.pdf", preview.id);
  await expect(page.getByLabel("Preview picture")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Remove preview picture" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Approve" })).toHaveCount(1);

  await fileItem(ownerPage, "brief.pdf").getByRole("button", { name: "Remove preview picture" }).click();
  await expect(cover(ownerPage, "brief.pdf")).toBeVisible();
  await expect.poll(async () => (await rows(owner, wid)).map((r) => r.kind)).toEqual(["deliverable"]);
  for (const r of [preview, small]) expect(await objectExists(r.object_path)).toBe(false);
  await owner.close();
});

test("deleting a file, or its workspace, leaves no picture behind", async ({ browser, page, context }) => {
  const wid = await workspaceWithProject(browser, page, "Delete pictures");
  await uploadFile(page, "shot.png", "image/png", png(400, 300));
  await uploadFile(page, "brief.pdf", "application/pdf", Buffer.from("%PDF-1.4\n"));
  await addPreview(page, "brief.pdf", "front.png", "image/png", png(400, 300));
  await expect(picture(page, "brief.pdf")).toBeVisible();
  await expect.poll(async () => (await rows(context, wid)).length).toBe(5);
  const all = await rows(context, wid);

  const item = fileItem(page, "brief.pdf");
  await item.getByText("Delete…").click();
  await item.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(page.getByRole("status")).toHaveText("File deleted.");
  await expect.poll(async () => (await rows(context, wid)).map((r) => r.kind)).toEqual(["deliverable", "small"]);

  await page.goto(`/w/${wid}`);
  const name = await page.getByRole("heading", { level: 1 }).innerText();
  await openSection(page, "Settings");
  await page.locator("summary", { hasText: "Delete workspace" }).click();
  await page.getByLabel("Type the workspace name to delete it").fill(name);
  await page.getByRole("button", { name: "Delete workspace" }).click();
  await expect(page).toHaveURL(/\/w(\?.*)?$/);
  for (const r of all) expect(await objectExists(r.object_path)).toBe(false);
});

test("a picture that can't be drawn still uploads, without a small copy", async ({ browser, page, context }) => {
  const wid = await workspaceWithProject(browser, page, "Broken picture");
  await uploadFile(page, "broken.png", "image/png", Buffer.from("not a picture"));
  await expect(picture(page, "broken.png")).toHaveCount(1);
  expect((await rows(context, wid)).map((r) => [r.kind, r.state])).toEqual([["deliverable", "stored"]]);
});

test("without JavaScript the upload and the preview work, and no small copy is made", async ({ browser }) => {
  const withJs = await browser.newContext();
  const setup = await withJs.newPage();
  const wid = await workspaceWithProject(browser, setup, "No script");
  const projectPath = new URL(setup.url()).pathname;
  const owner = await browser.newContext({ javaScriptEnabled: false, storageState: await withJs.storageState() });
  const page = await owner.newPage();
  await page.goto(projectPath);
  await uploadFile(page, "shot.png", "image/png", png(400, 300));
  await expect(picture(page, "shot.png")).toBeVisible();
  await uploadFile(page, "brief.pdf", "application/pdf", Buffer.from("%PDF-1.4\n"));
  await addPreview(page, "brief.pdf", "front.png", "image/png", png(400, 300));
  await expect(picture(page, "brief.pdf")).toBeVisible();
  expect((await rows(withJs, wid)).map((r) => r.kind)).toEqual(["deliverable", "deliverable", "preview"]);
  await owner.close();
  await withJs.close();
});
