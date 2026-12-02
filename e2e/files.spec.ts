import { download, FILE_HREF, fileItem, fileRows, objectExists, openProject, PROJECT_URL, upload } from "./support/files";
import { signUpAndConfirm } from "./support/users";
import { expect, test } from "./support/test";
import { createProject, createWorkspace, joinAsClient, logInAsAdmin, uniqueName } from "./support/workspaces";

// Issue #60, ADR 0036: the first storage slice. An owner delivers a file and a client downloads it;
// a client uploads one and the owner downloads it; nobody outside the workspace gets the file or
// learns it exists (threat model T1); and a store that fails leaves a storing row with no object,
// never an object with no row (T14; e2e/store-failure.spec.ts, which runs alone at the end).

test("an owner delivers a file and a client downloads it; a client uploads one and the owner downloads it", async ({
  browser,
  page,
  context,
}) => {
  const owner = await browser.newContext();
  const ownerPage = await owner.newPage();
  await logInAsAdmin(ownerPage);
  const wid = await createWorkspace(ownerPage, uniqueName("Files"));
  await createProject(ownerPage, "Launch");
  const client = await signUpAndConfirm(page, "files-client");
  await joinAsClient(owner, context, wid, client.email);

  const projectPath = await openProject(ownerPage, wid, "Launch");
  const projectId = projectPath.match(PROJECT_URL)?.[1] ?? projectPath.split("/").pop()!;
  await expect(ownerPage.getByText("No files yet.")).toBeVisible();
  const brief = Buffer.from("%PDF-1.4\n% the owner's brief\n");
  await upload(ownerPage, "brief.pdf", "application/pdf", brief);
  await expect(ownerPage.getByRole("status")).toHaveText("File uploaded.");
  await expect(fileItem(ownerPage, "brief.pdf")).toContainText("deliverable");

  await openProject(page, wid, "Launch");
  const got = await download(page, "brief.pdf");
  expect(got.filename).toBe("brief.pdf");
  expect(got.bytes.equals(brief)).toBe(true);

  const notes = Buffer.from("notes from the client\n");
  await upload(page, "notes.txt", "text/plain", notes);
  await expect(page.getByRole("status")).toHaveText("File uploaded.");
  await expect(fileItem(page, "notes.txt")).toContainText("from a client");

  await ownerPage.reload();
  const back = await download(ownerPage, "notes.txt");
  expect(back.filename).toBe("notes.txt");
  expect(back.bytes.equals(notes)).toBe(true);

  // Both rows are stored, with objects at their paths; kind came from the role.
  const rows = await fileRows(owner, projectId);
  expect(rows.map((r) => [r.name, r.kind, r.state])).toEqual([
    ["brief.pdf", "deliverable", "stored"],
    ["notes.txt", "upload", "stored"],
  ]);
  for (const r of rows) expect(await objectExists(r.object_path)).toBe(true);

  // The download is an attachment that can't run in Porchlet's origin (ADR 0036 decision 4).
  const res = await page.request.get(`/files/${rows[0].id}`);
  expect(res.status()).toBe(200);
  const headers = res.headers();
  expect(headers["content-type"]).toBe("application/pdf");
  expect(headers["content-disposition"]).toBe(`attachment; filename="brief.pdf"; filename*=UTF-8''brief.pdf`);
  expect(headers["x-content-type-options"]).toBe("nosniff");
  expect(headers["content-security-policy"]).toBe("sandbox; default-src 'none'; frame-ancestors 'none'");
  expect(headers["cache-control"]).toBe("no-store");
  await owner.close();
});

test("an outsider and another workspace's client get 404 for a file and its project", async ({ browser, page, context }) => {
  const owner = await browser.newContext();
  const ownerPage = await owner.newPage();
  await logInAsAdmin(ownerPage);
  const wid = await createWorkspace(ownerPage, uniqueName("Private files"));
  await createProject(ownerPage, "Secret");
  const projectPath = await openProject(ownerPage, wid, "Secret");
  await upload(ownerPage, "secret.txt", "text/plain", Buffer.from("secret\n"));
  await expect(ownerPage.getByRole("status")).toHaveText("File uploaded.");
  const href = await fileItem(ownerPage, "secret.txt").getByRole("link", { name: "Download" }).getAttribute("href");
  expect(href).toMatch(FILE_HREF);

  // A client of another workspace of the same owner.
  const other = await createWorkspace(ownerPage, uniqueName("Other"));
  const otherClient = await signUpAndConfirm(page, "files-other");
  await joinAsClient(owner, context, other, otherClient.email);
  expect((await page.request.get(href!)).status()).toBe(404);
  await page.goto(projectPath);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Page not found");

  // Someone in no workspace.
  const outsider = await browser.newContext();
  const outsiderPage = await outsider.newPage();
  await signUpAndConfirm(outsiderPage, "files-outsider");
  expect((await outsiderPage.request.get(href!)).status()).toBe(404);
  // An id that names no file gets the same answer, so the answer says nothing about existence.
  expect((await outsiderPage.request.get("/files/00000000-0000-4000-8000-000000000000")).status()).toBe(404);
  expect((await outsiderPage.request.get("/files/not-a-uuid")).status()).toBe(404);
  await outsider.close();
  await owner.close();
});
