import type { Browser, BrowserContext, Page } from "@playwright/test";
import { userClient } from "@e2e/support/clients";
import { fileItem, openProject, upload } from "@e2e/support/files";
import { enrolledUser, logInToChallenge, submitCode } from "@e2e/support/mfa";
import { png } from "@e2e/support/png";
import { expect, test } from "@e2e/support/test";
import { alertIn, signUpAndConfirm } from "@e2e/support/users";
import {
  addMember,
  createProject,
  createWorkspace,
  joinAsClient,
  logInAsAdmin,
  projectItem,
  rpc,
  uniqueName,
} from "@e2e/support/workspaces";

// M7 issue #305, spec #299 D13, D16, D20, D21, D23, ADR 0073, 0074: projects, people and settings
// are three pages with one menu, and each project is a framed picture.
//
// UI contract:
//   - Each page has a navigation "Workspace" with the links "Projects", "People" and (owner only)
//     "Settings"; the current one has aria-current="page".
//   - A project's item in the list "Projects" holds a link with its name, and either the picture
//     "Picture of <file>" (its small copy), the cover "Cover of <file>", or the words "Waiting for
//     its first file"; its state is in words.

// Next.js keeps pages already visited in the document, hidden; a label query finds those too.
const shown = (page: Page, label: string) => page.getByLabel(label, { exact: true }).filter({ visible: true });

const menu = (page: Page) => page.getByRole("navigation", { name: "Workspace" });
const menuLink = (page: Page, name: string) => menu(page).getByRole("link", { name, exact: true });

async function expectNotFound(page: Page, path: string) {
  await page.goto(path);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Page not found");
}

async function expectCurrent(page: Page, name: string) {
  await expect(menuLink(page, name)).toHaveAttribute("aria-current", "page");
  await expect(menu(page).locator('[aria-current="page"]')).toHaveCount(1);
}

// An owner of its own: the hourly upload cap is per account, and the E2E admin's is shared.
async function ownedWorkspace(browser: Browser, page: Page, tag: string, projects: string[]) {
  const admin = await browser.newContext();
  const adminPage = await admin.newPage();
  await logInAsAdmin(adminPage);
  const wid = await createWorkspace(adminPage, uniqueName(tag));
  for (const project of projects) await createProject(adminPage, project);
  await admin.close();

  const owner = await enrolledUser(browser, "frames-owner");
  await logInToChallenge(page, owner);
  await submitCode(page, owner.factor.next());
  await expect(page).toHaveURL(/\/w$/);
  await addMember(page.context(), wid, "owner");
  return wid;
}

async function uploadTo(page: Page, wid: string, project: string, name: string, type: string, bytes: Buffer) {
  await openProject(page, wid, project);
  await upload(page, name, type, bytes);
  await expect(page.getByRole("status")).toHaveText("File uploaded.");
}

type Row = { id: string; name: string; kind: string; preview_of: string | null; state: string };

async function rows(context: BrowserContext, wid: string): Promise<Row[]> {
  const res = await (await userClient(context))
    .from("files")
    .select("id,name,kind,preview_of,state")
    .eq("workspace_id", wid)
    .order("created_at");
  expect(res.status, JSON.stringify(res.error)).toBe(200);
  return res.data as Row[];
}

/** The stored small copy of the file called `name`. */
async function smallOf(context: BrowserContext, wid: string, name: string): Promise<string> {
  let id = "";
  await expect
    .poll(async () => {
      const all = await rows(context, wid);
      const file = all.find((r) => r.name === name && r.kind === "deliverable");
      id = all.find((r) => r.kind === "small" && r.preview_of === file?.id && r.state === "stored")?.id ?? "";
      return id;
    })
    .not.toBe("");
  return id;
}

for (const javaScriptEnabled of [true, false]) {
  test.describe(`JavaScript ${javaScriptEnabled ? "on" : "off"}`, () => {
    test.use({ javaScriptEnabled });

    test("an owner has three pages with one menu that marks the current one", async ({ page }) => {
      await logInAsAdmin(page);
      const name = uniqueName("Pages");
      const wid = await createWorkspace(page, name);
      for (const [label, path] of [
        ["People", `/w/${wid}/people`],
        ["Settings", `/w/${wid}/settings`],
        ["Projects", `/w/${wid}`],
      ]) {
        await menuLink(page, label).click();
        await expect(page).toHaveURL((url) => url.pathname === path);
        await expectCurrent(page, label);
        await expect(page.getByRole("heading", { level: 1 })).toHaveText(name);
      }
      await expect(page.getByRole("list", { name: "Members" })).toHaveCount(0);
      await expect(shown(page, "Client's email")).toHaveCount(0);
      await expect(shown(page, "Workspace name")).toHaveCount(0);
      await page.goto(`/w/${wid}/people`);
      await expect(page.getByRole("list", { name: "Members" })).toBeVisible();
      await expect(page.getByLabel("Client's email")).toBeVisible();
      await expect(shown(page, "Project name")).toHaveCount(0);
      await page.goto(`/w/${wid}/settings`);
      await expect(page.getByRole("button", { name: "Rename workspace" })).toBeVisible();
      await expect(page.getByRole("list", { name: "Members" })).toHaveCount(0);
    });

    test("each form's message shows on the page the form is on", async ({ page }) => {
      await logInAsAdmin(page);
      const wid = await createWorkspace(page, uniqueName("Messages"));
      const onPage = async (path: string, message: string) => {
        await expect(alertIn(page)).toHaveText(message);
        await expect(alertIn(page)).toHaveCount(1);
        await expect(page).toHaveURL((url) => url.pathname === path);
      };

      await page.getByLabel("Project name").fill("   ");
      await page.getByRole("button", { name: "Create project" }).click();
      await onPage(`/w/${wid}`, "Enter a project name of 1 to 120 characters, without hidden or control characters.");

      await page.goto(`/w/${wid}/people`);
      await page.getByLabel("Client's email").evaluate((input: HTMLInputElement) => {
        input.form!.noValidate = true;
      });
      await page.getByLabel("Client's email").fill("c\u202e@example.test");
      await page.getByRole("button", { name: "Send invitation" }).click();
      await onPage(`/w/${wid}/people`, "Enter a valid email address.");

      await page.goto(`/w/${wid}/settings`);
      await page.getByLabel("Workspace name", { exact: true }).fill("   ");
      await page.getByRole("button", { name: "Rename workspace" }).click();
      await onPage(`/w/${wid}/settings`, "Enter a workspace name of 1 to 80 characters, without hidden or control characters.");
    });
  });
}

test("a client gets the 404 on owner-only pages and sees no link to them", async ({ browser, page, context }) => {
  const admin = await browser.newContext();
  const adminPage = await admin.newPage();
  await logInAsAdmin(adminPage);
  const wid = await createWorkspace(adminPage, uniqueName("Client pages"));
  await signUpAndConfirm(page, "pages-client");
  await joinAsClient(context, wid);

  await page.goto(`/w/${wid}`);
  await expectCurrent(page, "Projects");
  await expect(menuLink(page, "Settings")).toHaveCount(0);
  await menuLink(page, "People").click();
  await expectCurrent(page, "People");
  await expect(page.getByRole("list", { name: "Members" }).getByRole("listitem")).toHaveCount(2);
  await expect(shown(page, "Client's email")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Leave workspace", includeHidden: true })).toHaveCount(1);
  await expect(menuLink(page, "Settings")).toHaveCount(0);
  await expectNotFound(page, `/w/${wid}/settings`);

  const outsider = await browser.newContext();
  const outsiderPage = await outsider.newPage();
  await signUpAndConfirm(outsiderPage, "pages-outsider");
  for (const path of [`/w/${wid}/people`, `/w/${wid}/settings`]) await expectNotFound(outsiderPage, path);
  await outsider.close();
  await admin.close();
});

test("each project is a frame with its newest file and its state in words", async ({ browser, page, context }) => {
  const owner = await browser.newContext();
  const ownerPage = await owner.newPage();
  const wid = await ownedWorkspace(browser, ownerPage, "Frames", ["Shots", "Brief", "Empty"]);
  await uploadTo(ownerPage, wid, "Shots", "old.png", "image/png", png(400, 300));
  await uploadTo(ownerPage, wid, "Shots", "new.png", "image/png", png(1200, 900));
  await uploadTo(ownerPage, wid, "Brief", "brief.pdf", "application/pdf", Buffer.from("%PDF-1.4\n"));
  const small = await smallOf(owner, wid, "new.png");

  await ownerPage.goto(`/w/${wid}`);
  const shots = projectItem(ownerPage, "Shots");
  await expect(shots.getByRole("img")).toHaveCount(1);
  await expect(shots.getByRole("img", { name: "Picture of new.png" })).toHaveAttribute("src", `/files/${small}`);
  const brief = projectItem(ownerPage, "Brief");
  await expect(brief.getByRole("figure", { name: "Cover of brief.pdf" })).toContainText("brief.pdf");
  await expect(brief.getByRole("img")).toHaveCount(0);
  const empty = projectItem(ownerPage, "Empty");
  await expect(empty).toContainText("Waiting for its first file");
  await expect(empty.getByRole("img")).toHaveCount(0);
  await expect(shots).toContainText("No client yet");

  await signUpAndConfirm(page, "frames-client");
  await joinAsClient(context, wid);
  await page.goto(`/w/${wid}`);
  await expect(projectItem(page, "Shots").getByRole("img", { name: "Picture of new.png" })).toBeVisible();
  await expect(projectItem(page, "Shots")).toContainText("Waiting for you");
  await ownerPage.reload();
  await expect(shots).toContainText("Waiting for the client");

  const files = (await rows(owner, wid)).filter((r) => r.kind === "deliverable");
  const decide = async (name: string, decision: "approved" | "changes_requested") => {
    const res = await rpc(context, "set_approval", {
      p_file_id: files.find((f) => f.name === name)!.id,
      p_decision: decision,
      p_comment: null,
    });
    expect(res.status, JSON.stringify(res.error)).toBeLessThan(300);
  };
  await decide("new.png", "approved");
  await ownerPage.reload();
  await expect(shots).toContainText("Waiting for the client"); // old.png has no answer yet
  await decide("old.png", "approved");
  await decide("brief.pdf", "changes_requested");
  await ownerPage.reload();
  await expect(shots).toContainText("Approved");
  await expect(brief).toContainText("Changes requested");
  await page.reload();
  await expect(projectItem(page, "Brief")).toContainText("Changes requested");
  await owner.close();
});

test("no frame asks for a full picture, and going back asks for no picture again", async ({ browser, page }) => {
  const wid = await ownedWorkspace(browser, page, "Kept", ["First", "Second"]);
  await uploadTo(page, wid, "First", "one.png", "image/png", png(1200, 900));
  await uploadTo(page, wid, "Second", "two.png", "image/png", png(1200, 900));
  const one = await smallOf(page.context(), wid, "one.png");
  const two = await smallOf(page.context(), wid, "two.png");

  // The page left by the last upload loads its full picture lazily: leave it before counting, or
  // that request is counted as the workspace page's.
  await page.goto("about:blank");
  let asked: string[] = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith("/files/")) asked.push(path.slice("/files/".length));
  });
  const drawn = async (project: string, id: string) => {
    const img = projectItem(page, project).getByRole("img");
    await expect(img).toHaveAttribute("src", `/files/${id}`);
    await img.scrollIntoViewIfNeeded();
    await expect.poll(() => img.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(0);
  };
  const back = async () => {
    await page.getByRole("main").getByRole("link", { name: /^Kept / }).click();
    await expect(page).toHaveURL((url) => url.pathname === `/w/${wid}`);
  };
  const open = async (project: string) => {
    await projectItem(page, project).getByRole("link", { name: project, exact: true }).click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(project);
  };

  await page.goto(`/w/${wid}`);
  await drawn("First", one);
  await drawn("Second", two);
  expect(asked.sort()).toEqual([one, two].sort());

  await open("First");
  // The project page's full picture loads lazily, so it can be asked for well after its element
  // shows. It has to have arrived before the count starts.
  const full = fileItem(page, "one.png").getByRole("img");
  await expect.poll(() => full.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0)).toBe(true);
  asked = [];
  await back();
  await drawn("First", one);
  await drawn("Second", two);
  expect(asked).toEqual([]);

  await open("Second");
  await shown(page, "File").setInputFiles({ name: "three.png", mimeType: "image/png", buffer: png(800, 600) });
  await page.getByRole("button", { name: "Upload file" }).click();
  await expect(page.getByRole("status")).toHaveText("File uploaded.");
  const three = await smallOf(page.context(), wid, "three.png");
  asked = [];
  await back();
  await drawn("First", one);
  await drawn("Second", three);
  // The new full picture may still arrive for the project page just left; only small copies count.
  expect(asked.filter((id) => id === one || id === two || id === three)).toEqual([three]);
});
