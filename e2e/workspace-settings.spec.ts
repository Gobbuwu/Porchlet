import { openSection } from "@e2e/support/workspace-pages";
import type { Page } from "@playwright/test";
import { anyButton, confirmStep } from "@e2e/support/confirm";
import { fileItem, fileRows, objectExists, openProject, upload } from "@e2e/support/files";
import { memberItems } from "@e2e/support/invites";
import { expect, test } from "@e2e/support/test";
import { alertIn, signUpAndConfirm } from "@e2e/support/users";
import { createProject, createWorkspace, joinAsClient, logInAsAdmin, rpc, uniqueName } from "@e2e/support/workspaces";

// Issue #267 (spec #260 US7, D7). UI contract:
//   - The workspace page has, for an owner only, a region "Workspace settings" with the field
//     "Workspace name" and button "Rename workspace", and a confirm step (#266) whose field
//     "Type the workspace name to delete it" goes with the button "Delete workspace".
//   - /settings has a region "Display name" with the field "Display name" and button "Save display name".
// The rules themselves are in supabase/tests/database/267_delete_workspace.test.sql.

const settings = (page: Page) => page.getByRole("region", { name: "Workspace settings" });

async function deleteWorkspace(page: Page, typed: string) {
  const step = confirmStep(settings(page), "Delete workspace");
  // The step may still be open from an earlier try.
  if (!(await anyButton(settings(page), "Delete workspace").isVisible())) await step.locator("summary").click();
  await step.getByLabel("Type the workspace name to delete it").fill(typed);
  await anyButton(settings(page), "Delete workspace").click();
}

for (const javaScriptEnabled of [true, false]) {
  test.describe(`JavaScript ${javaScriptEnabled ? "on" : "off"}`, () => {
    test.use({ javaScriptEnabled });

    test("an owner renames a workspace; a name of spaces is refused", async ({ page }) => {
      await logInAsAdmin(page);
      await createWorkspace(page, uniqueName("Before"));
      await openSection(page, "Settings");
      const name = uniqueName("After");
      await settings(page).getByLabel("Workspace name", { exact: true }).fill("   ");
      await settings(page).getByRole("button", { name: "Rename workspace" }).click();
      await expect(alertIn(page)).toHaveText("Enter a workspace name of 1 to 80 characters, without hidden or control characters.");
      await settings(page).getByLabel("Workspace name", { exact: true }).fill(name);
      await settings(page).getByRole("button", { name: "Rename workspace" }).click();
      await expect(page.getByRole("status")).toHaveText("Workspace renamed.");
      await expect(page.getByRole("heading", { level: 1 })).toHaveText(name);
    });

    test("an owner deletes a workspace by typing its name; its rows and stored files are gone", async ({ page, context }) => {
      await logInAsAdmin(page);
      const name = uniqueName("Doomed");
      const wid = await createWorkspace(page, name);
      await createProject(page, "Site");
      const projectId = (await openProject(page, wid, "Site")).split("/").pop()!;
      for (const file of ["one.txt", "two.txt"]) {
        await upload(page, file, "text/plain", Buffer.from(`${file}\n`));
        await expect(fileItem(page, file).getByRole("link", { name: "Download" })).toBeVisible();
      }
      const files = await fileRows(context, projectId);
      expect(files).toHaveLength(2);
      for (const f of files) expect(await objectExists(f.object_path)).toBe(true);

      // A wrong name deletes nothing, the files included.
      await page.goto(`/w/${wid}`);
      await openSection(page, "Settings");
      await deleteWorkspace(page, `${name}x`);
      await expect(alertIn(page)).toHaveText("That isn't this workspace's name, so nothing was deleted.");
      expect(await fileRows(context, projectId)).toHaveLength(2);
      for (const f of files) expect(await objectExists(f.object_path)).toBe(true);

      await deleteWorkspace(page, name);
      await expect(page).toHaveURL(/\/w\?notice=workspace-deleted$/);
      await expect(page.getByRole("status")).toHaveText("Workspace deleted.");
      await expect(page.getByRole("link", { name })).toHaveCount(0);
      expect(await fileRows(context, projectId)).toEqual([]);
      for (const f of files) expect(await objectExists(f.object_path)).toBe(false);
    });

    test("a member sets their display name, others see it, and an empty one clears it", async ({ browser, page, context }) => {
      const admin = await browser.newContext();
      const adminPage = await admin.newPage();
      await logInAsAdmin(adminPage);
      const wid = await createWorkspace(adminPage, uniqueName("Names"));
      const { email } = await signUpAndConfirm(page, "display-name");
      await joinAsClient(context, wid);

      const form = page.getByRole("region", { name: "Display name" });
      const save = async (name: string) => {
        await page.goto("/settings");
        await form.getByLabel("Display name").fill(name);
        await form.getByRole("button", { name: "Save display name" }).click();
      };
      await save("x".repeat(81));
      await expect(alertIn(page)).toHaveText("A display name can be up to 80 characters, without hidden or control characters.");
      await save("Hidden\u202espace");
      await expect(alertIn(page)).toHaveText("A display name can be up to 80 characters, without hidden or control characters.");
      await save("  Sam Client ");
      await expect(page.getByRole("status")).toHaveText("Display name saved.");
      await expect(form.getByLabel("Display name")).toHaveValue("Sam Client");
      await adminPage.goto(`/w/${wid}`);
      await openSection(adminPage, "People");
      await expect(memberItems(adminPage).filter({ hasText: email })).toContainText("(Sam Client)");

      await save("");
      await expect(page.getByRole("status")).toHaveText("Display name saved.");
      await adminPage.reload();
      await expect(memberItems(adminPage).filter({ hasText: email })).not.toContainText("Sam");
      await admin.close();
    });
  });
}

test("an upload still running stops the delete, and the workspace stays", async ({ page, context }) => {
  await logInAsAdmin(page);
  const name = uniqueName("Busy");
  const wid = await createWorkspace(page, name);
  await createProject(page, "Site");
  const projectId = (await openProject(page, wid, "Site")).split("/").pop()!;
  // A row in state storing, as add_file leaves it before the server stores the bytes.
  const added = await rpc(context, "add_file", { p_project_id: projectId, p_name: "busy.zip", p_size_bytes: 10, p_content_type: "application/zip" });
  expect(added.status).toBe(200);
  await page.goto(`/w/${wid}`);
  await openSection(page, "Settings");
  await deleteWorkspace(page, name);
  await expect(alertIn(page)).toHaveText("A file is still uploading. Try again 15 minutes after it was added.");
  await page.goto(`/w/${wid}`);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(name);
});

test("a client is offered neither, and the owner is", async ({ browser, page, context }) => {
  const admin = await browser.newContext();
  const adminPage = await admin.newPage();
  await logInAsAdmin(adminPage);
  const wid = await createWorkspace(adminPage, uniqueName("Settings"));
  await openSection(adminPage, "Settings");
  await expect(settings(adminPage)).toBeVisible();
  await signUpAndConfirm(page, "no-settings");
  await joinAsClient(context, wid);
  await page.goto(`/w/${wid}`);
  await expect(page.getByText("You are a client of this workspace.")).toBeVisible();
  for (const button of ["Rename workspace", "Delete workspace"]) {
    await expect(anyButton(page.getByRole("main"), button)).toHaveCount(0);
  }
  await admin.close();
});
