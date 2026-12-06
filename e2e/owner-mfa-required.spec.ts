import { confirmedUser } from "@e2e/support/mfa";
import { enrolOnSettings, MFA_REQUIRED } from "@e2e/support/settings";
import { fileRows, openProject, PROJECT_URL, upload } from "@e2e/support/files";
import { expect, randomIp, test } from "@e2e/support/test";
import { readSession, secretKey, supabaseEnv } from "@e2e/support/clients";
import { alertIn, fillLogin, signUpAndConfirm } from "@e2e/support/users";
import {
  createProject,
  createWorkspace,
  joinAsClient,
  logInAsAdmin,
  projectItem,
  uniqueName,
} from "@e2e/support/workspaces";
import type { BrowserContext, Page } from "@playwright/test";

// Ticket #112 (spec #104: US5; ADR 0050 decision 3): an owner without two-factor who does an owner
// action gets "Turn on two-factor sign-in in Settings to do this." with a link to /settings, on each
// owner form, and nothing changes. Locked test (ADR 0049): it fails on main, where the owner's
// actions succeed at AAL1.
//
// The contract: the answer is [role=alert] with the text above (message code mfa-required), "Settings"
// being a link to /settings inside the alert, shown on the form that was posted like any other
// refusal (ADR 0025). The refusal comes from the AAL check (the database, ADR 0050), whichever way the
// form was sent.
//
// The workspace's second owner is made the way joinAsClient makes a client: a membership row added
// with the local stack's secret key (only the instance admin can create a workspace, and the admin
// has a factor). That owner signs up and logs in with a password only: AAL1, no factor.

async function joinAsOwner(owner: BrowserContext, workspaceId: string) {
  const { url } = supabaseEnv();
  const key = secretKey();
  const { access_token } = await readSession(owner);
  const userId = (JSON.parse(Buffer.from(access_token.split(".")[1], "base64url").toString("utf8")) as { sub: string }).sub;
  const res = await fetch(`${url}/rest/v1/workspace_members`, {
    method: "POST",
    headers: { apikey: key, authorization: `Bearer ${key}`, "content-type": "application/json", prefer: "return=minimal" },
    body: JSON.stringify({ workspace_id: workspaceId, user_id: userId, role: "owner" }),
  });
  expect(res.status, `add owner: ${await res.clone().text()}`).toBe(201);
}

async function expectMfaRequired(page: Page) {
  await expect(alertIn(page)).toHaveText(MFA_REQUIRED);
  await expect(alertIn(page)).toHaveCount(1);
  await expect(alertIn(page).getByRole("link", { name: "Settings" })).toHaveAttribute("href", "/settings");
}

test("an owner with no two-factor gets the Settings answer on each owner form, and can act once it is on", async ({
  browser,
  page,
}) => {
  test.setTimeout(120_000);

  // The workspace, made by the admin (AAL2): two projects (one archived), a client, an open invitation.
  const admin = await browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": randomIp() } });
  const adminPage = await admin.newPage();
  await logInAsAdmin(adminPage);
  const wid = await createWorkspace(adminPage, uniqueName("Owner without 2FA"));
  await createProject(adminPage, "Plan");
  await createProject(adminPage, "Old");
  await projectItem(adminPage, "Old").getByRole("button", { name: "Archive" }).click();
  await expect(adminPage.getByRole("status")).toHaveText("Project archived.");
  const invitee = `invitee-${wid.slice(0, 8)}@example.test`;
  await adminPage.getByLabel("Client's email").fill(invitee);
  await adminPage.getByRole("button", { name: "Send invitation" }).click();
  await expect(
    adminPage.getByRole("list", { name: "Open invitations" }).getByRole("listitem", { name: invitee }),
  ).toBeVisible();

  const clientContext = await browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": randomIp() } });
  const clientPage = await clientContext.newPage();
  const client = await signUpAndConfirm(clientPage, "owner-mfa-client");
  await joinAsClient(clientContext, wid);

  // The second owner: a password session, no factor.
  const owner = await confirmedUser(browser, "owner-mfa-none");
  await page.goto("/login");
  await fillLogin(page, owner.email, owner.password);
  await expect(page).toHaveURL(/\/w$/);
  await joinAsOwner(page.context(), wid);
  const workspace = `/w/${wid}`;
  await page.goto(workspace);
  await expect(page.getByRole("button", { name: "Create project" })).toBeVisible();

  // Create a project.
  await page.getByLabel("Project name").fill("Sneaky");
  await page.getByRole("button", { name: "Create project" }).click();
  await expectMfaRequired(page);

  // Rename and archive an active project.
  await page.goto(workspace);
  await projectItem(page, "Plan").getByLabel("New name").fill("Renamed");
  await projectItem(page, "Plan").getByRole("button", { name: "Rename" }).click();
  await expectMfaRequired(page);
  await page.goto(workspace);
  await projectItem(page, "Plan").getByRole("button", { name: "Archive" }).click();
  await expectMfaRequired(page);

  // Restore the archived one.
  await page.goto(workspace);
  const archived = page.getByRole("list", { name: "Archived projects" }).getByRole("listitem", { name: "Old" });
  await archived.getByRole("button", { name: "Restore" }).click();
  await expectMfaRequired(page);

  // Invite, withdraw an invitation, remove a member.
  await page.goto(workspace);
  await page.getByLabel("Client's email").fill(`other-${wid.slice(0, 8)}@example.test`);
  await page.getByRole("button", { name: "Send invitation" }).click();
  await expectMfaRequired(page);
  await page.goto(workspace);
  await page
    .getByRole("list", { name: "Open invitations" })
    .getByRole("listitem", { name: invitee })
    .getByRole("button", { name: "Withdraw invitation" })
    .click();
  await expectMfaRequired(page);
  await page.goto(workspace);
  await page
    .getByRole("list", { name: "Members" })
    .getByRole("listitem")
    .filter({ hasText: client.email })
    .getByRole("button", { name: "Remove from workspace" })
    .click();
  await expectMfaRequired(page);

  // Upload a file to a project.
  const projectPath = await openProject(page, wid, "Plan");
  const projectId = projectPath.match(PROJECT_URL)![1];
  await upload(page, "plan.txt", "text/plain", Buffer.from("not stored"));
  await expectMfaRequired(page);
  expect(await fileRows(page.context(), projectId), "no file row").toEqual([]);

  // Nothing changed.
  await page.goto(workspace);
  await expect(projectItem(page, "Plan")).toBeVisible();
  await expect(projectItem(page, "Renamed")).toHaveCount(0);
  await expect(projectItem(page, "Sneaky")).toHaveCount(0);
  await expect(page.getByRole("list", { name: "Archived projects" }).getByRole("listitem", { name: "Old" })).toBeVisible();
  await expect(page.getByRole("list", { name: "Open invitations" }).getByRole("listitem", { name: invitee })).toBeVisible();
  await expect(page.getByRole("list", { name: "Open invitations" }).getByRole("listitem")).toHaveCount(1);
  await expect(page.getByRole("list", { name: "Members" }).getByRole("listitem").filter({ hasText: client.email })).toBeVisible();

  // The link in the answer leads to Settings; with two-factor on (AAL2) the same action works.
  await page.getByLabel("Project name").fill("Sneaky");
  await page.getByRole("button", { name: "Create project" }).click();
  await alertIn(page).getByRole("link", { name: "Settings" }).click();
  await expect(page).toHaveURL((url) => url.pathname === "/settings");
  await enrolOnSettings(page, "Phone", { first: true });
  await page.goto(workspace);
  await createProject(page, "After two-factor");

  await admin.close();
  await clientContext.close();
});
