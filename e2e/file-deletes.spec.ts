import { fileItem, fileRows, objectExists, openProject, secretKey, upload } from "./support/files";
import { alertIn, signUpAndConfirm, supabaseEnv } from "./support/users";
import { expect, test } from "./support/test";
import { createProject, createWorkspace, joinAsClient, logInAsAdmin, rpc, uniqueName } from "./support/workspaces";

// Issue #62, ADR 0036 decision 5: deleting files. The uploader (while a member) or an owner starts
// the delete, the server removes the object, then the row goes. A file whose object went missing
// behind the app's back shows "file missing" and can still be deleted. The rules themselves are
// pinned in supabase/tests/database/140_file_deletes.test.sql.

const deleteButton = (page: import("@playwright/test").Page, name: string) =>
  fileItem(page, name).getByRole("button", { name: "Delete" });

async function removeObjectBehindTheAppsBack(path: string) {
  const { url } = supabaseEnv();
  const key = secretKey();
  const res = await fetch(`${url}/storage/v1/object/deliverables/${path}`, {
    method: "DELETE",
    headers: { apikey: key, authorization: `Bearer ${key}` },
  });
  expect(res.status, await res.clone().text()).toBe(200);
}

test("a client deletes their own file but not the owner's; the owner deletes any file", async ({ browser, page, context }) => {
  const owner = await browser.newContext();
  const ownerPage = await owner.newPage();
  await logInAsAdmin(ownerPage);
  const wid = await createWorkspace(ownerPage, uniqueName("Deletes"));
  await createProject(ownerPage, "Cleanup");
  const client = await signUpAndConfirm(page, "deletes-client");
  await joinAsClient(owner, context, wid, client.email);

  const projectPath = await openProject(ownerPage, wid, "Cleanup");
  const projectId = projectPath.split("/").pop()!;
  await upload(ownerPage, "brief.pdf", "application/pdf", Buffer.from("%PDF-1.4\n"));
  await expect(fileItem(ownerPage, "brief.pdf").getByRole("link", { name: "Download" })).toBeVisible();

  await openProject(page, wid, "Cleanup");
  await upload(page, "mine.txt", "text/plain", Buffer.from("mine\n"));
  await expect(fileItem(page, "mine.txt").getByRole("link", { name: "Download" })).toBeVisible();
  await upload(page, "second.txt", "text/plain", Buffer.from("second\n"));
  await expect(fileItem(page, "second.txt").getByRole("link", { name: "Download" })).toBeVisible();
  const before = await fileRows(context, projectId);

  // The client sees Delete on their own files only, and the database refuses the rest anyway.
  await expect(deleteButton(page, "brief.pdf")).toHaveCount(0);
  const brief = before.find((r) => r.name === "brief.pdf")!;
  const refused = await rpc(context, "start_delete", { p_file_id: brief.id });
  expect(refused.status).toBe(403);

  await deleteButton(page, "mine.txt").click();
  await expect(page.getByRole("status")).toHaveText("File deleted.");
  await expect(fileItem(page, "mine.txt")).toHaveCount(0);
  const mine = before.find((r) => r.name === "mine.txt")!;
  expect(await objectExists(mine.object_path)).toBe(false);

  // The owner deletes the client's other file and their own.
  await ownerPage.reload();
  await deleteButton(ownerPage, "second.txt").click();
  await expect(fileItem(ownerPage, "second.txt")).toHaveCount(0);
  await deleteButton(ownerPage, "brief.pdf").click();
  await expect(fileItem(ownerPage, "brief.pdf")).toHaveCount(0);
  await expect(ownerPage.getByText("No files yet.")).toBeVisible();
  expect(await fileRows(owner, projectId)).toEqual([]);
  for (const r of before) expect(await objectExists(r.object_path)).toBe(false);
  await owner.close();
});

test("a file whose object went missing shows 'file missing' and can still be deleted", async ({ page, context }) => {
  await logInAsAdmin(page);
  const wid = await createWorkspace(page, uniqueName("Missing"));
  await createProject(page, "Lost");
  const projectId = (await openProject(page, wid, "Lost")).split("/").pop()!;
  await upload(page, "gone.txt", "text/plain", Buffer.from("soon gone\n"));
  await expect(fileItem(page, "gone.txt").getByRole("link", { name: "Download" })).toBeVisible();
  const [row] = await fileRows(context, projectId);

  await removeObjectBehindTheAppsBack(row.object_path);
  const res = await page.request.get(`/files/${row.id}`);
  expect(res.status()).toBe(410);
  expect(await res.text()).toBe("This file is missing.");

  await deleteButton(page, "gone.txt").click();
  await expect(page.getByRole("status")).toHaveText("File deleted.");
  await expect(page.getByText("No files yet.")).toBeVisible();
  expect(await fileRows(context, projectId)).toEqual([]);
});

test("a file still uploading can't be deleted yet", async ({ browser, page, context }) => {
  const owner = await browser.newContext();
  const ownerPage = await owner.newPage();
  await logInAsAdmin(ownerPage);
  const wid = await createWorkspace(ownerPage, uniqueName("Uploading"));
  await createProject(ownerPage, "Busy");
  const projectId = (await openProject(ownerPage, wid, "Busy")).split("/").pop()!;
  const client = await signUpAndConfirm(page, "deletes-busy");
  await joinAsClient(owner, context, wid, client.email);
  // A row in state storing, as add_file leaves it before the server stores the bytes.
  const added = await rpc(context, "add_file", {
    p_project_id: projectId,
    p_name: "busy.zip",
    p_size_bytes: 10,
    p_content_type: "application/zip",
  });
  expect(added.status).toBe(200);

  await openProject(page, wid, "Busy");
  await expect(fileItem(page, "busy.zip")).toContainText("uploading");
  await deleteButton(page, "busy.zip").click();
  await expect(alertIn(page)).toHaveText(
    "This file is still uploading. It can be deleted 15 minutes after it was added.",
  );
  expect(await fileRows(context, projectId)).toHaveLength(1);
  await owner.close();
});
