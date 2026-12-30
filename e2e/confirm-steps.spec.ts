import { openSection } from "@e2e/support/workspace-pages";
import type { Locator, Page } from "@playwright/test";
import { anyButton, confirmStep } from "@e2e/support/confirm";
import { fileItem, fileRows, openProject, upload } from "@e2e/support/files";
import { EMAILED, inviteFromPage, memberItems, openInvitations } from "@e2e/support/invites";
import { expect, test } from "@e2e/support/test";
import { newUser, signUpAndConfirm } from "@e2e/support/users";
import { createProject, createWorkspace, joinAsClient, logInAsAdmin, uniqueName } from "@e2e/support/workspaces";

// Issue #266 (spec #260 US6, D6): deleting a file, removing a member, withdrawing an invitation and
// leaving a workspace each ask first, naming the item. Going back changes nothing.

/** The step is closed at first; opened, it names the item; closed again, the button is out of reach. */
async function openAndGoBack(scope: Locator, button: string, item: string) {
  const step = confirmStep(scope, button);
  await expect(step).toHaveCount(1);
  await expect(anyButton(scope, button)).toBeHidden();
  await step.locator("summary").click();
  await expect(anyButton(scope, button)).toBeVisible();
  await expect(step).toContainText(item);
  await expect(step).toContainText("can't be undone");
  await step.locator("summary").click();
  await expect(anyButton(scope, button)).toBeHidden();
}

async function confirm(scope: Locator, button: string) {
  await confirmStep(scope, button).locator("summary").click();
  await anyButton(scope, button).click();
}

const status = (page: Page) => page.getByRole("status");

for (const javaScriptEnabled of [true, false]) {
  test.describe(`JavaScript ${javaScriptEnabled ? "on" : "off"}`, () => {
    test.use({ javaScriptEnabled });

    test("deleting a file asks first, naming the file", async ({ page, context }) => {
      await logInAsAdmin(page);
      const wid = await createWorkspace(page, uniqueName("Confirm file"));
      await createProject(page, "Site");
      const projectId = (await openProject(page, wid, "Site")).split("/").pop()!;
      await upload(page, "keep-me.txt", "text/plain", Buffer.from("keep\n"));
      const item = fileItem(page, "keep-me.txt");
      await expect(item.getByRole("link", { name: "Download" })).toBeVisible();

      await openAndGoBack(item, "Delete", "keep-me.txt");
      expect(await fileRows(context, projectId)).toHaveLength(1);

      await confirm(item, "Delete");
      await expect(status(page)).toHaveText("File deleted.");
      expect(await fileRows(context, projectId)).toEqual([]);
    });

    test("withdrawing an invitation asks first, naming the address", async ({ page }) => {
      await logInAsAdmin(page);
      const wid = await createWorkspace(page, uniqueName("Confirm invite"));
      const { email } = newUser("confirm-invite");
      await inviteFromPage(page, email, EMAILED);

      await openAndGoBack(openInvitations(page), "Withdraw invitation", email);
      await page.goto(`/w/${wid}`);
      await openSection(page, "People");
      await expect(openInvitations(page)).toHaveCount(1);

      await confirm(openInvitations(page), "Withdraw invitation");
      await expect(status(page)).toHaveText("Invitation withdrawn.");
      await expect(openInvitations(page)).toHaveCount(0);
    });

    test("removing a member asks first, naming the member", async ({ browser, page }) => {
      await logInAsAdmin(page);
      const wid = await createWorkspace(page, uniqueName("Confirm member"));
      const other = await browser.newContext();
      const client = await signUpAndConfirm(await other.newPage(), "confirm-member");
      await joinAsClient(other, wid);

      await page.goto(`/w/${wid}`);
      await openSection(page, "People");
      const row = memberItems(page).filter({ hasText: client.email });
      await openAndGoBack(row, "Remove from workspace", client.email);
      await page.goto(`/w/${wid}`);
      await openSection(page, "People");
      await expect(row).toHaveCount(1);

      await confirm(row, "Remove from workspace");
      await expect(status(page)).toHaveText("Member removed.");
      await expect(row).toHaveCount(0);
      await other.close();
    });

    test("leaving a workspace asks first, naming the workspace", async ({ browser, page, context }) => {
      const admin = await browser.newContext();
      const adminPage = await admin.newPage();
      await logInAsAdmin(adminPage);
      const name = uniqueName("Confirm leave");
      const wid = await createWorkspace(adminPage, name);
      await signUpAndConfirm(page, "confirm-leave");
      await joinAsClient(context, wid);

      await page.goto(`/w/${wid}`);
      await openSection(page, "People");
      const main = page.getByRole("main");
      await openAndGoBack(main, "Leave workspace", name);
      await page.goto(`/w/${wid}`);
      await openSection(page, "People");
      await expect(main.getByText("You are a client of this workspace.")).toBeVisible();

      await confirm(main, "Leave workspace");
      await expect(page).toHaveURL(/\/w\?notice=left-workspace$/);
      await admin.close();
    });
  });
}
