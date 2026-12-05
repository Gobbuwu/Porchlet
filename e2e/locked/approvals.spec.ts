import { download, fileItem, openProject, upload } from "@e2e/support/files";
import { signUpAndConfirm } from "@e2e/support/users";
import { expect, test } from "@e2e/support/test";
import { createProject, createWorkspace, joinAsClient, logInAsAdmin, uniqueName } from "@e2e/support/workspaces";

// Issue #63, spec #48 D6, US6-US8 and M3's done-when (locked, ADR 0049; moves to e2e/ unchanged).
// UI contract the code must meet (native form posts, ADR 0018):
//   - each deliverable's list item, for a client, has buttons "Approve" and "Request changes" and a
//     field labelled "Comment (optional)"; after a post the page says "Decision saved." in a status
//     region and the item shows "Your decision: Approved" or "Your decision: Changes requested";
//   - for any member the item has a list named "Decisions" with one item per deciding client:
//     "<email>: Approved" or "<email>: Changes requested", then the comment in quotes if there is one;
//   - a client upload has no approval buttons.

test("owner delivers, client downloads, approves, changes the decision and uploads their own file", async ({
  browser,
  page,
  context,
}) => {
  const owner = await browser.newContext();
  const ownerPage = await owner.newPage();
  await logInAsAdmin(ownerPage);
  const wid = await createWorkspace(ownerPage, uniqueName("Approvals"));
  await createProject(ownerPage, "Launch");
  const client = await signUpAndConfirm(page, "approvals-client");
  await joinAsClient(owner, context, wid, client.email);

  await openProject(ownerPage, wid, "Launch");
  const brief = Buffer.from("%PDF-1.4\n% the deliverable\n");
  await upload(ownerPage, "design.pdf", "application/pdf", brief);
  await expect(ownerPage.getByRole("status")).toHaveText("File uploaded.");

  await openProject(page, wid, "Launch");
  expect((await download(page, "design.pdf")).bytes.equals(brief)).toBe(true);
  const item = fileItem(page, "design.pdf");
  await item.getByLabel("Comment (optional)").fill("Bigger logo");
  await item.getByRole("button", { name: "Request changes" }).click();
  await expect(page.getByRole("status")).toHaveText("Decision saved.");
  await expect(fileItem(page, "design.pdf")).toContainText("Your decision: Changes requested");

  await fileItem(page, "design.pdf").getByRole("button", { name: "Approve" }).click();
  await expect(page.getByRole("status")).toHaveText("Decision saved.");
  await expect(fileItem(page, "design.pdf")).toContainText("Your decision: Approved");

  // Only the current decision counts, and the owner sees it.
  await ownerPage.reload();
  const decisions = fileItem(ownerPage, "design.pdf").getByRole("list", { name: "Decisions" }).getByRole("listitem");
  await expect(decisions).toHaveCount(1);
  await expect(decisions).toContainText(`${client.email}: Approved`);
  await expect(fileItem(ownerPage, "design.pdf").getByRole("button", { name: "Approve" })).toHaveCount(0);

  // The client uploads their own file; it can't be approved, and the owner downloads it.
  const notes = Buffer.from("notes from the client\n");
  await upload(page, "notes.txt", "text/plain", notes);
  await expect(page.getByRole("status")).toHaveText("File uploaded.");
  await expect(fileItem(page, "notes.txt").getByRole("button", { name: "Approve" })).toHaveCount(0);
  await ownerPage.reload();
  expect((await download(ownerPage, "notes.txt")).bytes.equals(notes)).toBe(true);
  await owner.close();
});

test("a comment with a bidi control is refused and the earlier decision stands", async ({ browser, page, context }) => {
  const owner = await browser.newContext();
  const ownerPage = await owner.newPage();
  await logInAsAdmin(ownerPage);
  const wid = await createWorkspace(ownerPage, uniqueName("Approvals text"));
  await createProject(ownerPage, "Launch");
  const client = await signUpAndConfirm(page, "approvals-text");
  await joinAsClient(owner, context, wid, client.email);
  await openProject(ownerPage, wid, "Launch");
  await upload(ownerPage, "design.pdf", "application/pdf", Buffer.from("%PDF-1.4\n"));
  await expect(ownerPage.getByRole("status")).toHaveText("File uploaded.");

  await openProject(page, wid, "Launch");
  await fileItem(page, "design.pdf").getByRole("button", { name: "Approve" }).click();
  await expect(fileItem(page, "design.pdf")).toContainText("Your decision: Approved");
  await fileItem(page, "design.pdf").getByLabel("Comment (optional)").fill("ok \u202edcba");
  await fileItem(page, "design.pdf").getByRole("button", { name: "Request changes" }).click();
  await expect(page.getByRole("alert")).toBeVisible();
  await page.reload();
  await expect(fileItem(page, "design.pdf")).toContainText("Your decision: Approved");
  await owner.close();
});
