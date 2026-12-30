import { openEdit, openSection } from "../support/workspace-pages";
import { randomBytes } from "node:crypto";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { anyButton, pressAndConfirm } from "../support/confirm";
import { download, fileItem, openProject, upload } from "../support/files";
import { HAS_ACCOUNT, memberItems, openInvitations } from "../support/invites";
import { alertIn, fillLogin, isAuthCookie } from "../support/users";
import { createProject, createWorkspace, projectItem, uniqueName } from "../support/workspaces";
import { waitForHydration } from "../support/test";
import {
  type Account,
  Codes,
  creds,
  enrol,
  expectNotFound,
  expectNotice,
  inviteLinkPath,
  logIn,
  logOut,
  removeAuthenticator,
} from "./support";

// One story per browser, on the deployment's own pages: the instance admin (the owner), a client,
// a client who deletes their account, and an outsider, all made by hosted-check-setup.sql. Serial:
// each step builds on the one before, so a failure skips the rest.
test.describe.configure({ mode: "serial" });

type Person = Account & { context: BrowserContext; page: Page };

let admin: Person;
let client: Person;
let leaver: Person;
let outsider: Person;

// The admin's factor, while it has one.
let factor: Codes | undefined;

// /settings asks for the current password in more than one form.
const deleteSection = (page: Page) => page.getByRole("region", { name: "Delete account" });

const PROJECT = "Launch";
const RENAMED = "Launch site";
// No spaces: Playwright's WebKit suggests "_" for them (measured), whatever the header says.
const BRIEF = { name: "Résumé-v2-brief.txt", bytes: Buffer.from("the owner's brief\n") };
const NOTES = { name: "notes.txt", bytes: Buffer.from("notes from the client\n") };
const LEFT_BEHIND = "left-behind.txt";

let workspaceName: string;
let workspaceId: string;
let projectPath: string;
let briefHref: string;

test.beforeAll(async ({ browser }, testInfo) => {
  const all = creds();
  const mine = all.browsers[testInfo.project.name];
  const person = async (account: Account): Promise<Person> => {
    const context = await browser.newContext();
    return { ...account, context, page: await context.newPage() };
  };
  [admin, client, leaver, outsider] = await Promise.all([all.admin, mine.client, mine.leaver, mine.outsider].map(person));
  workspaceName = uniqueName(`HC ${testInfo.project.name}`);
});

test.afterAll(async () => {
  // A run that failed halfway must not leave the next browser a factor whose secret is gone.
  if (factor) {
    try {
      // The failed step may have left the admin signed out, or signed in without the code.
      await admin.context.clearCookies();
      await admin.page.goto("/login");
      await fillLogin(admin.page, admin.email, admin.password);
      await expect(admin.page).toHaveURL(/\/mfa/);
      await admin.page.getByLabel("Code from your authenticator app").fill(await factor.next());
      await admin.page.getByRole("button", { name: "Verify" }).click();
      await expect(admin.page).toHaveURL(/\/w$/);
      await removeAuthenticator(admin.page, "Hosted check", factor);
      await expectNotice(admin.page, "Authenticator removed.");
    } catch {
      console.warn("the admin still has an authenticator: re-run hosted-check-setup.sql before the next run");
    }
  }
  for (const p of [admin, client, leaver, outsider]) await p?.context.close();
});

const workspacePath = () => `/w/${workspaceId}`;

/** The owner invites an account that exists: no email, a link to copy. Returns the link's path. */
async function invite(email: string): Promise<string> {
  await admin.page.goto(workspacePath());
  await openSection(admin.page, "People");
  await admin.page.getByLabel("Client's email").fill(email);
  await admin.page.getByRole("button", { name: "Send invitation" }).click();
  await expectNotice(admin.page, HAS_ACCOUNT);
  return inviteLinkPath(admin.page);
}

async function join(who: Person, link: string) {
  await who.page.goto(link);
  await who.page.getByRole("button", { name: "Join workspace" }).click();
  await expect(who.page).toHaveURL(`${workspacePath()}?notice=joined-workspace`);
}

async function refusedInvite(who: Person, link: string, message: RegExp) {
  await who.page.goto(link);
  await who.page.getByRole("button", { name: "Join workspace" }).click();
  await expect(alertIn(who.page)).toHaveText(message);
}

async function uploadIn(who: Person, name: string, bytes: Buffer, type = "text/plain") {
  await who.page.goto(projectPath);
  await upload(who.page, name, type, bytes);
  await expectNotice(who.page, "File uploaded.");
}

test("[M1-US2, M4-US4, M4-US5] the owner logs in; without two-factor every owner action is refused", async () => {
  await logIn(admin.page, admin);
  await admin.page.getByLabel("Workspace name").fill(workspaceName);
  await admin.page.getByRole("button", { name: "Create workspace" }).click();
  await expect(alertIn(admin.page)).toHaveText("Turn on two-factor sign-in in Settings to do this.");
  await expect(alertIn(admin.page).getByRole("link", { name: "Settings" })).toHaveAttribute("href", "/settings");
});

test("[M4-US1, M4-US3, M4-US9] the owner turns two-factor on in /settings, adds a backup and removes it", async () => {
  await admin.page.goto("/settings");
  await expect(admin.page.getByText(admin.email)).toBeVisible();
  await expect(admin.page.getByRole("link", { name: "Change password" })).toHaveAttribute("href", "/reset");
  factor = await enrol(admin.page, "Hosted check", admin.password, true);
  const backup = await enrol(admin.page, "Backup", admin.password, false);
  await removeAuthenticator(admin.page, "Backup", backup);
  // Removing the factor the session was verified with drops it to AAL1, and with another factor
  // left the app then asks for that one's code before /settings shows again. Wait for the answer,
  // then load /settings afresh, so the proxy decides which of the two this session gets.
  const removed = admin.page.getByRole("status").filter({ hasText: "Authenticator removed." });
  const challenge = admin.page.getByRole("button", { name: "Verify" });
  await expect(removed.or(challenge).first()).toBeVisible();
  await admin.page.goto("/settings");
  if (new URL(admin.page.url()).pathname === "/mfa") {
    await admin.page.getByLabel("Code from your authenticator app").fill(await factor.next());
    await challenge.click();
    await expect(admin.page).toHaveURL(/\/settings$/);
  }
  await expect(admin.page.getByRole("list", { name: "Authenticators" }).getByRole("listitem")).toHaveCount(1);
});

test("[M1-US3, M4-US2] the owner logs out, and the next login asks for a code", async () => {
  await logOut(admin.page);
  expect((await admin.context.cookies()).filter((c) => isAuthCookie(c.name))).toEqual([]);
  await admin.page.goto("/w");
  await expect(admin.page).toHaveURL(/\/login\?next=%2Fw$/);

  await logIn(admin.page, admin, /\/mfa\?next=%2Fw$/);
  await admin.page.getByLabel("Code from your authenticator app").fill(factor!.wrong());
  await admin.page.getByRole("button", { name: "Verify" }).click();
  await expect(alertIn(admin.page)).toHaveText("That code is wrong. Try again.");
  await admin.page.getByLabel("Code from your authenticator app").fill(await factor!.next());
  await admin.page.getByRole("button", { name: "Verify" }).click();
  await expect(admin.page).toHaveURL(/\/w$/);
});

test("[M2-US1, M2-US2] the owner creates a workspace and a project, renames, archives and restores it", async () => {
  workspaceId = await createWorkspace(admin.page, workspaceName);
  await expect(admin.page.getByText("You are an owner of this workspace.")).toBeVisible();
  await createProject(admin.page, PROJECT);
  await openEdit(projectItem(admin.page, PROJECT));
  await projectItem(admin.page, PROJECT).getByLabel("New name").fill(RENAMED);
  await projectItem(admin.page, PROJECT).getByRole("button", { name: "Rename" }).click();
  await expectNotice(admin.page, "Project renamed.");
  await openEdit(projectItem(admin.page, RENAMED));
  await projectItem(admin.page, RENAMED).getByRole("button", { name: "Archive" }).click();
  await expectNotice(admin.page, "Project archived.");
  await admin.page
    .getByRole("list", { name: "Archived projects" })
    .getByRole("listitem", { name: RENAMED })
    .getByRole("button", { name: "Restore" })
    .click();
  await expectNotice(admin.page, "Project restored.");
  projectPath = await openProject(admin.page, workspaceId, RENAMED);
});

test("[M4-US11] the instance admin can't delete their account", async () => {
  await admin.page.goto("/settings");
  await deleteSection(admin.page).getByLabel("Current password").fill(admin.password);
  await admin.page.getByRole("button", { name: "Delete my account" }).click();
  await expect(alertIn(admin.page)).toHaveText("This is the instance admin's account, so it can't be deleted.");
});

test("[M1-US6, M1-US13] ?next= only goes to this site, and login works without JavaScript", async ({ browser, baseURL }) => {
  for (const next of ["https://evil.example/", "//evil.example/", "/\\evil.example", "javascript:alert(1)"]) {
    await client.context.clearCookies();
    await client.page.goto(`/login?next=${encodeURIComponent(next)}`);
    await fillLogin(client.page, client.email, client.password);
    await expect(client.page, `next=${next}`).toHaveURL(`${baseURL}/w`);
  }
  await client.context.clearCookies();
  await logInTo(client, "/settings");

  const noJs = await browser.newContext({ javaScriptEnabled: false });
  const page = await noJs.newPage();
  await logIn(page, client);
  await logOut(page);
  await expectNotice(page, "You are signed out."); // the form's message, without JavaScript
  await noJs.close();

  // The session cookie is HttpOnly and, over HTTPS, __Host- prefixed and Secure.
  const cookies = (await client.context.cookies()).filter((c) => isAuthCookie(c.name));
  expect(cookies.length).toBeGreaterThan(0);
  for (const c of cookies) {
    expect(c.httpOnly, `${c.name} HttpOnly`).toBe(true);
    if (baseURL!.startsWith("https:")) {
      expect(c.name).toMatch(/^__Host-/);
      expect(c.secure, `${c.name} Secure`).toBe(true);
    }
  }
});

async function logInTo(who: Person, path: string) {
  await who.page.goto(`/login?next=${encodeURIComponent(path)}`);
  await fillLogin(who.page, who.email, who.password);
  await expect(who.page).toHaveURL((url) => url.pathname === path);
}

test("[M2-US4, M2-US5, M2-US7, M4-US8] invite by copied link, send again, withdraw, wrong account, used link", async () => {
  await logIn(outsider.page, outsider);
  await expect(outsider.page.getByText("You are not in any workspace yet.")).toBeVisible();

  const link = await invite(client.email);
  await refusedInvite(outsider, link, /^This invitation is for a different email address\./);

  const first = await invite(outsider.email);
  await openInvitations(admin.page).filter({ hasText: outsider.email }).getByRole("button", { name: "Send again" }).click();
  await expectNotice(admin.page, HAS_ACCOUNT);
  const second = await inviteLinkPath(admin.page, first);
  await refusedInvite(outsider, first, /^This invite link is not valid/);
  await pressAndConfirm(openInvitations(admin.page).filter({ hasText: outsider.email }), "Withdraw invitation");
  await expectNotice(admin.page, "Invitation withdrawn.");
  await refusedInvite(outsider, second, /^This invite link is not valid/);

  await join(client, link);
  await expectNotice(client.page, "You joined the workspace.");
  await refusedInvite(client, link, /^This invitation was already used\.$/);
});

test("[M2-US8] the owner sees members' emails; the client sees names only and no owner controls", async () => {
  await admin.page.goto(workspacePath());
  await openSection(admin.page, "People");
  await expect(memberItems(admin.page)).toHaveCount(2);
  await expect(memberItems(admin.page).filter({ hasText: client.email })).toContainText("client");

  await client.page.goto(workspacePath());
  await expect(client.page.getByText("You are a client of this workspace.")).toBeVisible();
  await openSection(client.page, "People");
  await expect(memberItems(client.page)).toHaveCount(2);
  await expect(client.page.getByRole("list", { name: "Members" })).not.toContainText("@");
  await openSection(client.page, "Projects");
  await expect(projectItem(client.page, RENAMED)).toBeVisible();
  for (const button of ["Rename", "Archive", "Create project", "Remove from workspace"]) {
    await expect(anyButton(client.page.getByRole("main"), button)).toHaveCount(0);
  }
});

test("[M3-US1, M3-US2, M3-US3, M3-US4, M3-US5] owner and client upload and download, as attachments", async ({ browserName }) => {
  await uploadIn(admin, BRIEF.name, BRIEF.bytes);
  await uploadIn(client, NOTES.name, NOTES.bytes);
  await expect(fileItem(client.page, NOTES.name)).toContainText("from a client");
  await expect(fileItem(client.page, BRIEF.name)).toContainText("deliverable");
  await expect(fileItem(client.page, BRIEF.name)).toContainText(`${BRIEF.bytes.length} B`);

  const got = await download(client.page, BRIEF.name);
  // Playwright's WebKit on Windows suggests "_" for each non-ASCII character (measured on the #207
  // Netlify run, 2026-12-27; Linux WebKit keeps the name), so there it can only be the ASCII form.
  // The server's real filename is checked in the Content-Disposition assertion below.
  const ascii = BRIEF.name.replace(/[^\x20-\x7e]/g, "_");
  expect(browserName === "webkit" ? [BRIEF.name, ascii] : [BRIEF.name]).toContain(got.filename);
  expect(got.bytes.equals(BRIEF.bytes)).toBe(true);
  await admin.page.goto(projectPath);
  const back = await download(admin.page, NOTES.name);
  expect(back.bytes.equals(NOTES.bytes)).toBe(true);

  briefHref = (await fileItem(admin.page, BRIEF.name).getByRole("link", { name: "Download" }).getAttribute("href"))!;
  const response = await client.page.request.get(briefHref);
  expect(response.status()).toBe(200);
  const headers = response.headers();
  expect(headers["content-type"]).toContain("text/plain");
  expect(headers["content-disposition"]).toMatch(/^attachment; filename="[^"]*"; filename\*=UTF-8''R%C3%A9sum%C3%A9/);
  expect(headers["x-content-type-options"]).toBe("nosniff");
  expect(headers["content-security-policy"]).toBe("sandbox; default-src 'none'; frame-ancestors 'none'");
  expect(headers["cache-control"]).toContain("no-store");
});

test("[M3-US11, M4-US14] SVG, HTML and a file over 4 MB are refused with a message", async () => {
  for (const [name, type, content] of [
    ["x.svg", "image/svg+xml", '<svg xmlns="http://www.w3.org/2000/svg"/>'],
    ["x.html", "text/html", "<!doctype html><p>x"],
  ]) {
    await client.page.goto(projectPath);
    await upload(client.page, name, type, Buffer.from(content));
    await expect(alertIn(client.page), name).toContainText("This type of file can't be uploaded.");
  }
  await client.page.goto(projectPath);
  // The size check runs in the field's change handler, so the field must be hydrated first, as in
  // e2e/upload-limits.spec.ts. Without the wait WebKit set the file before hydration on the #207
  // Netlify run 3 (2026-12-27) and no message appeared; a later "Upload file" click does show it.
  await waitForHydration(client.page);
  await client.page.getByLabel("File", { exact: true }).setInputFiles({
    name: "big.txt",
    mimeType: "text/plain",
    buffer: Buffer.alloc(4 * 1024 * 1024 + 1, "a"),
  });
  await expect(alertIn(client.page)).toHaveText("This file is too big. Files can be up to 4 MB.");
  await client.page.goto(projectPath);
  await expect(client.page.getByRole("list", { name: "Files" }).getByRole("listitem")).toHaveCount(2);
});

test("[M3-US6, M3-US7, M3-US8, M3-US17] the client approves, then asks for changes; the owner sees it", async () => {
  await client.page.goto(projectPath);
  // Only the owner's deliverable can be decided, and only the client's own file deleted.
  await expect(fileItem(client.page, NOTES.name).getByRole("button", { name: "Approve" })).toHaveCount(0);
  await expect(anyButton(fileItem(client.page, BRIEF.name), "Delete")).toHaveCount(0);
  await fileItem(client.page, BRIEF.name).getByRole("button", { name: "Approve" }).click();
  await expectNotice(client.page, "Decision saved.");
  await client.page.goto(projectPath);
  await expect(fileItem(client.page, BRIEF.name)).toContainText("Your decision: Approved");

  await fileItem(client.page, BRIEF.name).getByLabel("Comment (optional)").fill("Bigger title, please");
  await fileItem(client.page, BRIEF.name).getByRole("button", { name: "Request changes" }).click();
  await expectNotice(client.page, "Decision saved.");

  await admin.page.goto(projectPath);
  const decisions = fileItem(admin.page, BRIEF.name).getByRole("list", { name: "Decisions" }).getByRole("listitem");
  await expect(decisions).toHaveCount(1);
  await expect(decisions).toContainText(`${client.email}: Changes requested`);
  await expect(decisions).toContainText("Bigger title, please");
});

test("[M2-US9, M3-US16] the outsider sees nothing of the workspace", async () => {
  await outsider.page.goto("/w");
  await expect(outsider.page.getByText("You are not in any workspace yet.")).toBeVisible();
  await expectNotFound(outsider.page, workspacePath());
  await expectNotFound(outsider.page, projectPath);
  expect((await outsider.page.request.get(briefHref)).status()).toBe(404);
});

test("[M3-US12, M4-US13] an upload works with JavaScript off", async ({ browser }) => {
  const noJs = await browser.newContext({ javaScriptEnabled: false });
  const page = await noJs.newPage();
  await logIn(page, client);
  await page.goto(projectPath);
  await upload(page, "no-js.txt", "text/plain", Buffer.from("sent by a plain form\n"));
  await expectNotice(page, "File uploaded.");
  await expect(fileItem(page, "no-js.txt")).toBeVisible();
  await noJs.close();
});

test("[M3-US19] an archived project keeps its files readable and takes no new ones", async () => {
  await admin.page.goto(workspacePath());
  await openEdit(projectItem(admin.page, RENAMED));
  await projectItem(admin.page, RENAMED).getByRole("button", { name: "Archive" }).click();
  await expectNotice(admin.page, "Project archived.");

  await client.page.goto(projectPath);
  await expect(client.page.getByText(/^This project is archived/)).toBeVisible();
  await expect(client.page.getByRole("button", { name: "Upload file" })).toHaveCount(0);
  await expect(client.page.getByRole("button", { name: "Approve" })).toHaveCount(0);
  expect((await download(client.page, BRIEF.name)).bytes.equals(BRIEF.bytes)).toBe(true);

  await admin.page.goto(workspacePath());
  await admin.page
    .getByRole("list", { name: "Archived projects" })
    .getByRole("listitem", { name: RENAMED })
    .getByRole("button", { name: "Restore" })
    .click();
  await expectNotice(admin.page, "Project restored.");
});

test("[M3-US9, M3-US10] the client deletes their own file; the owner deletes any file", async () => {
  await client.page.goto(projectPath);
  await pressAndConfirm(fileItem(client.page, NOTES.name), "Delete");
  await expect(fileItem(client.page, NOTES.name)).toHaveCount(0);
  await admin.page.goto(projectPath);
  await pressAndConfirm(fileItem(admin.page, "no-js.txt"), "Delete");
  await expect(fileItem(admin.page, "no-js.txt")).toHaveCount(0);
});

test("[M1-US9, M1-US12, M4-US10] a client changes their password, then deletes their account; the upload and the decision stay", async () => {
  await logIn(leaver.page, leaver);
  await join(leaver, await invite(leaver.email));
  await uploadIn(leaver, LEFT_BEHIND, Buffer.from("this stays\n"));
  await leaver.page.goto(projectPath);
  await fileItem(leaver.page, BRIEF.name).getByRole("button", { name: "Approve" }).click();
  await expectNotice(leaver.page, "Decision saved.");

  const newPassword = `pw-${randomBytes(18).toString("base64url")}`;
  const change = async (current: string, next: string) => {
    await leaver.page.goto("/reset");
    await leaver.page.getByLabel("Current password").fill(current);
    await leaver.page.getByLabel(/^New password/).fill(next);
    await leaver.page.getByRole("button", { name: "Save new password" }).click();
  };
  await change("not-the-current-password", newPassword);
  await expect(alertIn(leaver.page)).toHaveText("Your current password is wrong.");
  await change(leaver.password, "basketball123");
  await expect(alertIn(leaver.page)).toContainText("too common or has appeared in a data breach");
  await change(leaver.password, newPassword);
  await expect(leaver.page).toHaveURL(/\/w\?notice=password-changed$/);

  await leaver.page.goto("/settings");
  await deleteSection(leaver.page).getByLabel("Current password").fill(leaver.password); // the old one
  await leaver.page.getByRole("button", { name: "Delete my account" }).click();
  await expect(alertIn(leaver.page)).toHaveText("Your current password is wrong.");
  await deleteSection(leaver.page).getByLabel("Current password").fill(newPassword);
  await leaver.page.getByRole("button", { name: "Delete my account" }).click();
  await expect(leaver.page).toHaveURL(/\/\?notice=account-deleted$/);
  await leaver.page.goto("/w");
  await expect(leaver.page).toHaveURL(/\/login\?next=%2Fw$/);

  await admin.page.goto(projectPath);
  await expect(fileItem(admin.page, LEFT_BEHIND)).toContainText("from a former member");
  await expect(fileItem(admin.page, BRIEF.name).getByRole("list", { name: "Decisions" })).toContainText(
    "a former member: Approved",
  );
  await pressAndConfirm(fileItem(admin.page, LEFT_BEHIND), "Delete");
  await expect(fileItem(admin.page, LEFT_BEHIND)).toHaveCount(0);
});

test("[M2-US6, M3-US18] a client leaves; invited again and removed by the owner, loses access at once", async () => {
  await client.page.goto(workspacePath());
  await pressAndConfirm(client.page.getByRole("main"), "Leave workspace");
  await expect(client.page).toHaveURL(/\/w\?notice=left-workspace$/);
  await expectNotFound(client.page, workspacePath());

  await join(client, await invite(client.email));
  expect((await client.page.request.get(briefHref)).status()).toBe(200);
  await admin.page.goto(workspacePath());
  await openSection(admin.page, "People");
  await pressAndConfirm(memberItems(admin.page).filter({ hasText: client.email }), "Remove from workspace");
  await expectNotice(admin.page, "Member removed.");
  await expectNotFound(client.page, workspacePath());
  expect((await client.page.request.get(briefHref)).status()).toBe(404);
});

// The workspace itself stays: the app has no way to delete one; hosted-check-cleanup.sql does.
test("[M4-US3] clean up: delete the last file and turn the owner's two-factor off", async () => {
  await admin.page.goto(projectPath);
  await pressAndConfirm(fileItem(admin.page, BRIEF.name), "Delete");
  await expect(fileItem(admin.page, BRIEF.name)).toHaveCount(0);
  await removeAuthenticator(admin.page, "Hosted check", factor!);
  await expectNotice(admin.page, "Authenticator removed.");
  factor = undefined;
});
