import { openEdit, openSection } from "../support/workspace-pages";
import { randomBytes } from "node:crypto";
import { expect, test, type BrowserContext, type Locator, type Page } from "@playwright/test";
import { anyButton, confirmStep, pressAndConfirm } from "../support/confirm";
import { download, fileItem, openProject, upload } from "../support/files";
import { png } from "../support/png";
import { answerFile } from "../support/review";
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
  signOut,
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
const REVIEW = "Logo review";

let workspaceName: string;
let workspaceId: string;
let projectPath: string;
let briefHref: string;
let reviewPath: string;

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
      await signOut(admin.context);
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

/** The file's picture is there and the browser could draw it. */
async function expectDrawn(scope: Locator, file: string) {
  const picture = scope.getByRole("img", { name: `Picture of ${file}` });
  await picture.scrollIntoViewIfNeeded();
  await expect.poll(() => picture.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(0);
}

test("[M1-US2, M4-US4, M4-US5] the owner logs in; without two-factor every owner action is refused", async () => {
  await logIn(admin.page, admin);
  await admin.page.getByLabel("Workspace name").fill(workspaceName);
  await admin.page.getByRole("button", { name: "Create workspace" }).click();
  await expect(alertIn(admin.page)).toHaveText("Turn on two-factor sign-in in Settings to do this.");
  await expect(alertIn(admin.page).getByRole("link", { name: "Settings" })).toHaveAttribute("href", "/settings");
});

test("[M4-US1, M4-US3, M4-US9, M7-US10] the owner turns two-factor on in /settings, adds a backup and removes it", async () => {
  await admin.page.goto("/settings");
  await expect(admin.page.getByText(admin.email)).toBeVisible();
  await expect(admin.page.getByRole("link", { name: "Change password" })).toHaveAttribute("href", "/reset");
  factor = await enrol(admin.page, "Hosted check", admin.password, true);
  const backup = await enrol(admin.page, "Backup", admin.password, false);
  await removeAuthenticator(admin.page, "Backup", backup);
  // Checking Backup's code moved the session onto it, so removing it leaves the other factor's code owed (#307).
  await expect(admin.page).toHaveURL((url) => url.pathname === "/mfa");
  await expectNotice(admin.page, "Authenticator removed.");
  await admin.page.getByLabel("Code from your authenticator app").fill(await factor.next());
  await admin.page.getByRole("button", { name: "Verify" }).click();
  await expect(admin.page).toHaveURL((url) => url.pathname === "/settings");
  await expectNotice(admin.page, "Authenticator removed.");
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
    await signOut(client.context);
    await client.page.goto(`/login?next=${encodeURIComponent(next)}`);
    await fillLogin(client.page, client.email, client.password);
    await expect(client.page, `next=${next}`).toHaveURL(`${baseURL}/w`);
  }
  await signOut(client.context);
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

test("[M2-US4, M2-US5, M2-US7, M4-US8, AU-US6] invite by copied link, send again, withdraw, wrong account, used link", async () => {
  await logIn(outsider.page, outsider);
  await expect(outsider.page.getByText("You are not in any workspace yet.")).toBeVisible();

  const link = await invite(client.email);
  await refusedInvite(outsider, link, /^This invitation is for a different email address\./);

  const first = await invite(outsider.email);
  await openInvitations(admin.page).filter({ hasText: outsider.email }).getByRole("button", { name: "Send again" }).click();
  await expectNotice(admin.page, HAS_ACCOUNT);
  const second = await inviteLinkPath(admin.page, first);
  await refusedInvite(outsider, first, /^This invite link is not valid/);
  const open = openInvitations(admin.page).filter({ hasText: outsider.email });
  await expect(anyButton(open, "Withdraw invitation")).toBeHidden();
  await expect(confirmStep(open, "Withdraw invitation")).toContainText("can't be undone");
  await pressAndConfirm(open, "Withdraw invitation");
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

test("[M3-US1, M3-US2, M3-US3, M3-US4, M3-US5, AU-US4] owner and client upload and download, as attachments", async ({ browserName }) => {
  await uploadIn(admin, BRIEF.name, BRIEF.bytes);
  await uploadIn(client, NOTES.name, NOTES.bytes);
  await expect(fileItem(client.page, NOTES.name)).toContainText("from a client");
  await expect(fileItem(client.page, BRIEF.name)).toContainText("deliverable");
  await expect(fileItem(client.page, BRIEF.name)).toContainText(`${BRIEF.bytes.length} B`);
  await expect(fileItem(client.page, NOTES.name)).toContainText("by you");
  await expect(fileItem(client.page, BRIEF.name)).toContainText("by an owner");
  await expect(fileItem(client.page, BRIEF.name).locator("time")).toHaveText(/^\d{4}-\d\d-\d\d \d\d:\d\d UTC$/);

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
  await answerFile(client.page, BRIEF.name, "Approve");
  await expectNotice(client.page, "Decision saved.");
  await client.page.goto(projectPath);
  await expect(fileItem(client.page, BRIEF.name)).toContainText("Your decision: Approved");

  await answerFile(client.page, BRIEF.name, "Request changes", "Bigger title, please");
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

test("[M7-US5, M7-US6] the owner adds a preview picture, and sees which files wait for the client", async () => {
  await admin.page.goto(workspacePath());
  await createProject(admin.page, REVIEW);
  reviewPath = await openProject(admin.page, workspaceId, REVIEW);
  for (const [name, type, bytes] of [
    ["first.pdf", "application/pdf", Buffer.from("%PDF-1.4\n")],
    ["shot.png", "image/png", png(900, 600)],
  ] as const) {
    await admin.page.goto(reviewPath);
    await upload(admin.page, name, type, bytes);
    await expectNotice(admin.page, "File uploaded.");
  }
  const first = fileItem(admin.page, "first.pdf");
  await expect(first.getByRole("figure", { name: "Cover of first.pdf" })).toBeVisible();
  await first.getByLabel("Preview picture").setInputFiles({ name: "front.png", mimeType: "image/png", buffer: png(600, 400) });
  await first.getByRole("button", { name: "Add preview picture" }).click();
  await expectDrawn(first, "first.pdf");
  await expect(first.getByRole("list", { name: "Decisions" }).getByRole("listitem")).toHaveText([`Waiting for ${client.email}`]);
});

test("[M7-US1, M7-US2, M7-US3, M7-US4] the client reviews one file at a time, changes an answer, and is told when nothing waits", async () => {
  const page = client.page;
  const review = page.getByRole("region", { name: "Review" });
  const lit = review.getByRole("heading", { level: 2 });
  const others = page.getByRole("navigation", { name: "Also waiting" }).getByRole("link");
  const answered = (name: string) =>
    page.getByRole("list", { name: "Answered files" }).getByRole("listitem", { name, exact: true });

  await page.goto(reviewPath);
  await expect(lit).toHaveText("first.pdf");
  await expectDrawn(review, "first.pdf");
  await expect(others).toHaveText(["shot.png"]);
  await others.click();
  await expect(lit).toHaveText("shot.png");
  await expectDrawn(review, "shot.png");

  await page.goto(reviewPath);
  await review.getByRole("button", { name: "Approve" }).click();
  await expect(answered("first.pdf")).toContainText("Your decision: Approved");
  await expect(lit).toHaveText("shot.png");
  await answerFile(page, "first.pdf", "Request changes", "Bigger logo");
  await expect(answered("first.pdf")).toContainText("Your decision: Changes requested");

  await page.goto(reviewPath);
  await review.getByRole("button", { name: "Approve" }).click();
  await expect(lit).toHaveText("Nothing needs you");
  await expect(review).toHaveAttribute("data-lamp", "off");

  await admin.page.goto(reviewPath);
  const said = (name: string) => fileItem(admin.page, name).getByRole("list", { name: "Decisions" }).getByRole("listitem");
  await expect(said("first.pdf")).toHaveText([`${client.email}: Changes requested “Bigger logo”`]);
  await expect(said("shot.png")).toHaveText([`${client.email}: Approved`]);
});

test("[M7-US7, AU-US5] projects, people and settings are pages with titles and Log out; the client gets no settings", async () => {
  await admin.page.goto(workspacePath());
  for (const name of ["People", "Settings", "Projects"] as const) await openSection(admin.page, name);
  await expect(admin.page).toHaveTitle(`${workspaceName} · Porchlet`);
  await admin.page.goto(reviewPath);
  await expect(admin.page).toHaveTitle(`${REVIEW} · ${workspaceName} · Porchlet`);

  await client.page.goto(workspacePath());
  await openSection(client.page, "People");
  await expect(client.page.getByRole("navigation", { name: "Workspace" }).getByRole("link", { name: "Settings" })).toHaveCount(0);
  await expectNotFound(client.page, `${workspacePath()}/settings`);
  for (const path of ["/w", "/settings", workspacePath(), `${workspacePath()}/people`, reviewPath]) {
    await client.page.goto(path);
    await expect(client.page.getByRole("button", { name: "Log out" }), path).toHaveCount(1);
  }
});

test("[M7-US9] no page scrolls sideways on a phone", async () => {
  for (const [who, paths] of [
    [admin, ["/w", "/settings", workspacePath(), `${workspacePath()}/people`, `${workspacePath()}/settings`, reviewPath]],
    [client, ["/w", workspacePath(), reviewPath]],
  ] as const) {
    const before = who.page.viewportSize()!;
    await who.page.setViewportSize({ width: 390, height: 844 });
    for (const path of paths) {
      await who.page.goto(path);
      await expect(who.page.getByRole("heading", { level: 1 })).toBeVisible();
      const over = await who.page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(over, path).toBeLessThanOrEqual(0);
    }
    await who.page.setViewportSize(before);
  }
});

test("[AU-US7] a member sets a display name, and the owner renames the workspace", async () => {
  const name = client.page.getByRole("region", { name: "Display name" });
  await client.page.goto("/settings");
  await name.getByLabel("Display name").fill("Sam Client");
  await name.getByRole("button", { name: "Save display name" }).click();
  await expectNotice(client.page, "Display name saved.");

  await admin.page.goto(workspacePath());
  await openSection(admin.page, "People");
  await expect(memberItems(admin.page).filter({ hasText: client.email })).toContainText("(Sam Client)");
  workspaceName = `${workspaceName} renamed`;
  await openSection(admin.page, "Settings");
  const settings = admin.page.getByRole("region", { name: "Workspace settings" });
  await settings.getByLabel("Workspace name", { exact: true }).fill(workspaceName);
  await settings.getByRole("button", { name: "Rename workspace" }).click();
  await expectNotice(admin.page, "Workspace renamed.");
  await expect(admin.page.getByRole("heading", { level: 1 })).toHaveText(workspaceName);
});

test("[AU-US11] a member ends their other sessions with their password", async ({ browser }) => {
  const elsewhere = await browser.newContext();
  const other = await elsewhere.newPage();
  await logIn(other, client);

  await client.page.goto("/settings");
  const section = client.page.getByRole("region", { name: "Where you're signed in" });
  const sessions = section.getByRole("list", { name: "Sessions" }).getByRole("listitem");
  const before = await sessions.count();
  expect(before).toBeGreaterThanOrEqual(2);
  const end = async (password: string) => {
    await section.getByLabel("Current password").fill(password);
    await section.getByRole("button", { name: "End session" }).click();
  };
  await end("not-the-password");
  await expect(alertIn(client.page)).toHaveText("Your current password is wrong.");
  await expect(sessions).toHaveCount(before);
  await end(client.password);
  await expectNotice(client.page, "Ended. Any browser you signed out has to log in again.");
  await expect(sessions).toHaveCount(1);
  await other.goto("/w");
  await expect(other).toHaveURL(/\/login\?next=%2Fw$/);
  await elsewhere.close();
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
  await openSection(client.page, "People");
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

test("[AU-US7, AU-US6, M4-US3] clean up: delete the workspace with its files, and turn the owner's two-factor off", async () => {
  await admin.page.goto(workspacePath());
  await openSection(admin.page, "Settings");
  const settings = admin.page.getByRole("region", { name: "Workspace settings" });
  await expect(anyButton(settings, "Delete workspace")).toBeHidden();
  const step = confirmStep(settings, "Delete workspace");
  await step.locator("summary").click();
  await step.getByLabel("Type the workspace name to delete it").fill(workspaceName);
  await anyButton(settings, "Delete workspace").click();
  await expect(admin.page).toHaveURL(/\/w\?notice=workspace-deleted$/);
  await expectNotFound(admin.page, projectPath);
  expect((await admin.page.request.get(briefHref)).status()).toBe(404);
  await removeAuthenticator(admin.page, "Hosted check", factor!);
  await expectNotice(admin.page, "Authenticator removed.");
  factor = undefined;
});
