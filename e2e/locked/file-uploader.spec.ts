import { userClient } from "@e2e/support/clients";
import { fileItem, openProject, upload } from "@e2e/support/files";
import { expect, test } from "@e2e/support/test";
import { signUpAndConfirm } from "@e2e/support/users";
import { createProject, createWorkspace, joinAsClient, logInAsAdmin, uniqueName } from "@e2e/support/workspaces";

// Issue #264 (spec #260 D4; M3-US3 of spec #48: "who uploaded it, when"): each file in a project's
// list shows who uploaded it and when. An owner sees a client's email; a client sees display names
// only (decision D3), and "an owner" or "a client" for a member who has set none. The time is UTC in
// a <time> element, to the minute.

test("the file list shows who uploaded each file and when", async ({ browser, page, context }) => {
  const owner = await browser.newContext();
  const ownerPage = await owner.newPage();
  const admin = await logInAsAdmin(ownerPage);
  const wid = await createWorkspace(ownerPage, uniqueName("Uploader"));
  await createProject(ownerPage, "Launch");
  const client = await signUpAndConfirm(page, "uploader");
  await joinAsClient(context, wid);

  const from = Date.now();
  await openProject(ownerPage, wid, "Launch");
  await upload(ownerPage, "brief.pdf", "application/pdf", Buffer.from("%PDF-1.4\n"));
  await expect(ownerPage.getByRole("status")).toHaveText("File uploaded.");
  await openProject(page, wid, "Launch");
  await upload(page, "notes.txt", "text/plain", Buffer.from("notes\n"));
  await expect(page.getByRole("status")).toHaveText("File uploaded.");
  await ownerPage.reload();

  await expect(fileItem(ownerPage, "brief.pdf")).toContainText("by you");
  await expect(fileItem(ownerPage, "notes.txt")).toContainText(`by ${client.email}`);
  await expect(fileItem(page, "notes.txt")).toContainText("by you");
  await expect(fileItem(page, "brief.pdf")).toContainText("by an owner");
  // A client never gets an owner's email (decision D3).
  expect(await page.content()).not.toContain(admin.email);

  for (const [viewer, name] of [[ownerPage, "notes.txt"], [page, "brief.pdf"]] as const) {
    const time = fileItem(viewer, name).locator("time");
    await expect(time).toHaveCount(1);
    const iso = (await time.getAttribute("datetime"))!;
    const at = Date.parse(iso);
    // The clocks of this machine and the database container are the same one; 1 minute for rounding.
    expect(at, iso).toBeGreaterThanOrEqual(from - 60_000);
    expect(at, iso).toBeLessThanOrEqual(Date.now() + 60_000);
    await expect(time).toHaveText(`${new Date(at).toISOString().slice(0, 16).replace("T", " ")} UTC`);
  }

  // Another client sees the uploader's display name once they have one, never the email.
  const saved = await (await userClient(context)).from("profiles").update({ display_name: "Kim Client" }).not("id", "is", null).select("id");
  expect(saved.data, JSON.stringify(saved.error)).toHaveLength(1);
  const second = await browser.newContext();
  const secondPage = await second.newPage();
  await signUpAndConfirm(secondPage, "uploader-two");
  await joinAsClient(second, wid);
  await openProject(secondPage, wid, "Launch");
  await expect(fileItem(secondPage, "notes.txt")).toContainText("by Kim Client");
  expect(await secondPage.content()).not.toContain(client.email);
  await second.close();
  await owner.close();
});
