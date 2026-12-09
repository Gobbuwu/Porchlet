import { publicClient, readSession, secretClient, sessionCookies } from "@e2e/support/clients";
import { download, fileItem, openProject, upload } from "@e2e/support/files";
import { SITE } from "@e2e/support/invites";
import { expect, randomIp, test } from "@e2e/support/test";
import { alertIn, fillLogin, signUpAndConfirm } from "@e2e/support/users";
import { createProject, createWorkspace, joinAsClient, logInAsAdmin, uniqueName } from "@e2e/support/workspaces";
import type { BrowserContext, Page } from "@playwright/test";

// M4 issue #115, ADR 0052, spec #104 US10, US11, D9 (locked, ADR 0049): a client deletes their
// account on /settings. UI contract:
//   - /settings has a section (heading "Delete account", a landmark region of that name) with a field
//     labelled "Current password" and a button "Delete my account".
//   - A wrong password answers the alert "Your current password is wrong." (the existing message code
//     current-password-wrong, src/lib/auth/messages.ts) and counts in the login-failure limits
//     (ADR 0015): the 6th try in a row answers "Too many attempts, try again later.".
//   - delete_account's owns_workspace answers the alert "You own a workspace, so you can't delete your
//     account yet." (new message code owns-workspace).
//   - Success lands on / (query string allowed) with the status "Your account has been deleted.", signs
//     the browser out and ends every session of the account.
//   - The owner's project page shows "a former member" for what the deleted client left: in the
//     file's list item ("from a former member") and in the "Decisions" list ("a former member: Approved").
test.describe.configure({ timeout: 90_000 });

const deleteSection = (page: Page) => page.getByRole("region", { name: "Delete account" });

async function tryDelete(page: Page, password: string) {
  await deleteSection(page).getByLabel("Current password").fill(password);
  await deleteSection(page).getByRole("button", { name: "Delete my account" }).click();
}

test("a client deletes their account: signed out, sessions dead, uploads and decisions stay as a former member's", async ({
  browser,
  page,
  context,
}) => {
  const owner = await browser.newContext();
  const ownerPage = await owner.newPage();
  await logInAsAdmin(ownerPage);
  const wid = await createWorkspace(ownerPage, uniqueName("Delete account"));
  await createProject(ownerPage, "Launch");
  await openProject(ownerPage, wid, "Launch");
  await upload(ownerPage, "design.pdf", "application/pdf", Buffer.from("%PDF-1.4\n"));
  await expect(ownerPage.getByRole("status")).toHaveText("File uploaded.");

  const client = await signUpAndConfirm(page, "delete-me");
  await joinAsClient(context, wid);
  await openProject(page, wid, "Launch");
  const notes = Buffer.from("notes from a client who left\n");
  await upload(page, "notes.txt", "text/plain", notes);
  await expect(page.getByRole("status")).toHaveText("File uploaded.");
  await fileItem(page, "design.pdf").getByRole("button", { name: "Approve" }).click();
  await expect(fileItem(page, "design.pdf")).toContainText("Your decision: Approved");

  // A wrong password deletes nothing and the person stays signed in.
  await page.goto("/settings");
  await expect(page.getByRole("heading", { name: "Delete account" })).toBeVisible();
  await tryDelete(page, "not-the-password");
  await expect(alertIn(page)).toHaveText("Your current password is wrong.");
  await page.goto("/w");
  await expect(page).toHaveURL(/\/w$/);

  // The right one deletes it.
  const session = await readSession(context);
  await page.goto("/settings");
  await tryDelete(page, client.password);
  await expect(page).toHaveURL(new RegExp(`^${SITE}/(\\?.*)?$`));
  await expect(page.getByRole("status")).toHaveText("Your account has been deleted.");

  // Signed out here, and dead everywhere: the old tokens and the password no longer work.
  expect(await sessionCookies(context)).toHaveLength(0);
  await page.goto("/w");
  await expect(page).toHaveURL(/\/login\?next=/);
  const anon = publicClient();
  expect((await anon.auth.getUser(session.access_token)).error, "the old access token").not.toBeNull();
  expect((await anon.auth.refreshSession({ refresh_token: session.refresh_token })).error, "the old refresh token").not.toBeNull();
  expect((await anon.auth.signInWithPassword({ email: client.email, password: client.password })).error, "the password").not.toBeNull();
  await page.goto("/login");
  await fillLogin(page, client.email, client.password);
  await expect(alertIn(page)).toBeVisible();

  // The owner still has the upload (and can download it) and the decision, from "a former member".
  await openProject(ownerPage, wid, "Launch");
  await expect(fileItem(ownerPage, "notes.txt")).toContainText("a former member");
  await expect(fileItem(ownerPage, "notes.txt")).not.toContainText(client.email);
  const got = await download(ownerPage, "notes.txt");
  expect(got.bytes.equals(notes)).toBe(true);
  await expect(fileItem(ownerPage, "design.pdf").getByRole("list", { name: "Decisions" })).toContainText("a former member: Approved");
  await owner.close();
});

test("five wrong passwords block deleting an account, even with the right one next, and nothing is deleted", async ({
  browser,
  page,
}) => {
  const client = await signUpAndConfirm(page, "delete-limit");
  // A fresh page for each try, as in rate-limit.spec.ts: every wrong try shows the same alert, so
  // on one page the check could pass on the last try's alert while this one is still in flight,
  // and the next fill could land before that answer re-renders the form.
  for (let i = 0; i < 5; i++) {
    await page.goto("/settings");
    await expect(alertIn(page)).toHaveCount(0);
    await tryDelete(page, "not-the-password");
    await expect(alertIn(page)).toHaveText("Your current password is wrong.");
  }
  await page.goto("/settings");
  await expect(alertIn(page)).toHaveCount(0);
  await tryDelete(page, client.password);
  await expect(alertIn(page)).toHaveText("Too many attempts, try again later.");

  // The account is still there: it logs in from another address.
  const other = await browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": randomIp() } });
  const otherPage = await other.newPage();
  await otherPage.goto("/login");
  await fillLogin(otherPage, client.email, client.password);
  await expect(otherPage).toHaveURL(/\/w$/);
  await other.close();
});

// Test setup, as joinAsClient does: the app has no way to make a second owner, so the secret key
// adds the membership. The person is an owner who is not the instance admin and has no second factor.
async function makeOwner(context: BrowserContext, workspaceId: string) {
  const { access_token } = await readSession(context);
  const userId = (JSON.parse(Buffer.from(access_token.split(".")[1], "base64url").toString("utf8")) as { sub: string }).sub;
  const res = await secretClient().from("workspace_members").insert({ workspace_id: workspaceId, user_id: userId, role: "owner" });
  expect(res.status, `add owner: ${JSON.stringify(res.error)}`).toBe(201);
}

test("an owner can't delete their account while they own a workspace", async ({ browser, page, context }) => {
  const admin = await browser.newContext();
  const adminPage = await admin.newPage();
  await logInAsAdmin(adminPage);
  const wid = await createWorkspace(adminPage, uniqueName("Owner delete"));
  const person = await signUpAndConfirm(page, "delete-owner");
  await makeOwner(context, wid);

  await page.goto("/settings");
  await tryDelete(page, person.password);
  await expect(alertIn(page)).toHaveText("You own a workspace, so you can't delete your account yet.");
  await page.goto(`/w/${wid}`);
  await expect(page.getByText("You are an owner of this workspace.")).toBeVisible();
  expect((await anonSignIn(person)).error, "the account still logs in").toBeNull();
  await admin.close();
});

async function anonSignIn(person: { email: string; password: string }) {
  return publicClient().auth.signInWithPassword(person);
}
