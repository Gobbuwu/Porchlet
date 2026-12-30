import type { Browser, BrowserContext, Page } from "@playwright/test";
import { userClient } from "@e2e/support/clients";
import { fileItem, openProject, upload } from "@e2e/support/files";
import { enrolledUser, logInToChallenge, submitCode } from "@e2e/support/mfa";
import { expect, test } from "@e2e/support/test";
import { signUpAndConfirm } from "@e2e/support/users";
import { addMember, createProject, createWorkspace, joinAsClient, logInAsAdmin, uniqueName } from "@e2e/support/workspaces";

// M7 issue #303, spec #299 D1, D4, D9, D10, D11, D16: the page where a client reviews a file.
// UI contract:
//   - a region named "Review" is the lit scene. Its data-lamp is "on" while a file waits, else "off";
//   - it holds the one file under the lamp, with its name as the level 2 heading, "Approve",
//     "Request changes" and "Comment (optional)" (with JavaScript the field opens on the first press
//     of "Request changes"; the second press sends);
//   - the other waiting files are links, named by file name, in a navigation "Also waiting";
//   - answered files are items of a list "Answered files", with the form behind "Change your answer";
//   - with nothing waiting the level 2 heading is "Nothing needs you".

const PDF = Buffer.from("%PDF-1.4\n");

type Setup = { projectId: string; path: string; files: string[]; owner: BrowserContext };

/** A workspace and project with an owner of their own (the upload cap is per account), and `page`
 * signed in as a client who is on the project's page. */
async function setUp(browser: Browser, page: Page, tag: string, files: string[]): Promise<Setup> {
  const admin = await browser.newContext();
  const adminPage = await admin.newPage();
  await logInAsAdmin(adminPage);
  const wid = await createWorkspace(adminPage, uniqueName(tag));
  await createProject(adminPage, "Launch");
  await admin.close();

  const owner = await browser.newContext();
  const ownerPage = await owner.newPage();
  const user = await enrolledUser(browser, "review-owner");
  await logInToChallenge(ownerPage, user);
  await submitCode(ownerPage, user.factor.next());
  await expect(ownerPage).toHaveURL(/\/w$/);
  await addMember(owner, wid, "owner");
  const path = await openProject(ownerPage, wid, "Launch");
  for (const name of files) {
    await upload(ownerPage, name, "application/pdf", PDF);
    await expect(fileItem(ownerPage, name)).toBeVisible();
  }

  await signUpAndConfirm(page, "review-client");
  await joinAsClient(page.context(), wid);
  await openProject(page, wid, "Launch");
  return { projectId: path.split("/").pop()!, path, files, owner };
}

const stage = (page: Page) => page.getByRole("region", { name: "Review" });
const lit = (page: Page) => stage(page).getByRole("heading", { level: 2 });
const others = (page: Page) => page.getByRole("navigation", { name: "Also waiting" }).getByRole("link");
const answered = (page: Page, name: string) =>
  page.getByRole("list", { name: "Answered files" }).getByRole("listitem", { name, exact: true });

async function fileId(context: BrowserContext, projectId: string, name: string): Promise<string> {
  const res = await (await userClient(context)).from("files").select("id").eq("project_id", projectId).eq("name", name).single();
  expect(res.status, JSON.stringify(res.error)).toBe(200);
  return (res.data as { id: string }).id;
}

/** The client's stored decisions, by file name. */
async function decisions(context: BrowserContext, projectId: string) {
  const res = await (await userClient(context)).from("approvals").select("decision,comment,files!inner(name,project_id)").eq("files.project_id", projectId);
  expect(res.status, JSON.stringify(res.error)).toBe(200);
  const rows = res.data as unknown as { decision: string; comment: string | null; files: { name: string } }[];
  return Object.fromEntries(rows.map((r) => [r.files.name, [r.decision, r.comment]]));
}

/** Presses "Request changes" and fills the comment, whether or not the field was already open. */
async function writeChanges(page: Page, comment: string) {
  const field = stage(page).getByLabel("Comment (optional)");
  if (!(await field.isVisible())) await stage(page).getByRole("button", { name: "Request changes" }).click();
  await field.fill(comment);
  await stage(page).getByRole("button", { name: "Request changes" }).click();
}

async function oldestFirstAndPickAnother(page: Page, setup: Setup) {
  await expect(stage(page)).toHaveAttribute("data-lamp", "on");
  await expect(lit(page)).toHaveText("first.pdf");
  await expect(others(page)).toHaveText(setup.files.slice(1));

  await others(page).filter({ hasText: "second.pdf" }).click();
  await expect(lit(page)).toHaveText("second.pdf");
  await expect(others(page)).toHaveText(setup.files.filter((name) => name !== "second.pdf"));
  expect(new URL(page.url()).searchParams.get("file")).toBe(await fileId(setup.owner, setup.projectId, "second.pdf"));

  for (const unknown of ["00000000-0000-4000-8000-000000000000", "not-an-id"]) {
    await page.goto(`${setup.path}?file=${unknown}`);
    await expect(lit(page)).toHaveText("first.pdf");
  }
}

async function approveThenNext(page: Page, setup: Setup) {
  await page.goto(setup.path);
  await stage(page).getByRole("button", { name: "Approve" }).click();
  await expect(page.getByRole("status")).toHaveText("Decision saved.");
  await expect(lit(page)).toHaveText("second.pdf");
  await expect(answered(page, "first.pdf")).toContainText("Your decision: Approved");
  expect(await decisions(page.context(), setup.projectId)).toEqual({ "first.pdf": ["approved", null] });
}

async function refusedAnswerStays(page: Page, setup: Setup) {
  await page.goto(`${setup.path}?file=${await fileId(setup.owner, setup.projectId, "third.pdf")}`);
  await writeChanges(page, "ok \u202edcba");
  await expect(stage(page).getByRole("alert")).toContainText("without hidden or control characters");
  await expect(lit(page)).toHaveText("third.pdf");
  expect(Object.keys(await decisions(page.context(), setup.projectId))).toEqual(["first.pdf"]);
}

async function changeTheAnswer(page: Page, setup: Setup) {
  const item = answered(page, "first.pdf");
  await expect(item.getByRole("button", { name: "Request changes" })).toBeHidden();
  await item.locator("summary", { hasText: "Change your answer" }).click();
  const field = item.getByLabel("Comment (optional)");
  if (!(await field.isVisible())) await item.getByRole("button", { name: "Request changes" }).click();
  await field.fill("Bigger logo");
  await item.getByRole("button", { name: "Request changes" }).click();
  await expect(page.getByRole("status")).toHaveText("Decision saved.");
  await expect(answered(page, "first.pdf")).toContainText("Your decision: Changes requested");
  expect((await decisions(page.context(), setup.projectId))["first.pdf"]).toEqual(["changes_requested", "Bigger logo"]);
}

async function nothingLeft(page: Page, setup: Setup) {
  await page.goto(setup.path);
  for (const name of ["second.pdf", "third.pdf"]) {
    await expect(lit(page)).toHaveText(name);
    await stage(page).getByRole("button", { name: "Approve" }).click();
    await expect(answered(page, name)).toContainText("Your decision: Approved");
  }
  await expect(lit(page)).toHaveText("Nothing needs you");
  await expect(stage(page)).toHaveAttribute("data-lamp", "off");
  await expect(stage(page).getByRole("button", { name: "Approve" })).toHaveCount(0);
  await expect(page.getByRole("navigation", { name: "Also waiting" })).toHaveCount(0);
}

const THREE = ["first.pdf", "second.pdf", "third.pdf"];

test("the oldest waiting file is under the lamp, and ?file= picks another", async ({ browser, page }) => {
  const setup = await setUp(browser, page, "Review order", THREE.slice(0, 2));
  await oldestFirstAndPickAnother(page, setup);
  await setup.owner.close();
});

test("approving shows the next file; a refusal keeps the file, with its message", async ({ browser, page }) => {
  const setup = await setUp(browser, page, "Review answers", THREE);
  // The comment field stays closed until it is asked for.
  await expect(stage(page).getByRole("button", { name: "Request changes" })).toBeVisible();
  await expect(stage(page).getByLabel("Comment (optional)")).toBeHidden();
  await approveThenNext(page, setup);
  await refusedAnswerStays(page, setup);
  await setup.owner.close();
});

test("an answer can be changed, and with nothing waiting the page says so", async ({ browser, page }) => {
  const setup = await setUp(browser, page, "Review change", THREE);
  await approveThenNext(page, setup);
  await changeTheAnswer(page, setup);
  await nothingLeft(page, setup);
  await setup.owner.close();
});

test("a project with no files says nothing needs you, and the client can send one", async ({ browser, page }) => {
  const setup = await setUp(browser, page, "Review empty", []);
  await expect(lit(page)).toHaveText("Nothing needs you");
  await expect(stage(page)).toHaveAttribute("data-lamp", "off");
  await upload(page, "notes.txt", "text/plain", Buffer.from("notes\n"));
  await expect(page.getByRole("list", { name: "Files you sent" }).getByRole("listitem", { name: "notes.txt" })).toBeVisible();
  await expect(lit(page)).toHaveText("Nothing needs you");
  await setup.owner.close();
});

test("without JavaScript the order, the answers and the empty page work the same", async ({ browser, page }) => {
  const setup = await setUp(browser, page, "Review no script", THREE);
  const context = await browser.newContext({ javaScriptEnabled: false, storageState: await page.context().storageState() });
  const plain = await context.newPage();
  await plain.goto(setup.path);
  await oldestFirstAndPickAnother(plain, setup);
  await plain.goto(setup.path);
  await expect(stage(plain).getByLabel("Comment (optional)")).toBeVisible();
  await approveThenNext(plain, setup);
  await refusedAnswerStays(plain, setup);
  await plain.goto(setup.path);
  await changeTheAnswer(plain, setup);
  await nothingLeft(plain, setup);
  await context.close();
  await setup.owner.close();
});

// The lowest contrast of any text in the scene against what is really behind it: the page is shot
// with the text made invisible, and each line is compared with the worst pixel under it.
async function worstContrast(page: Page): Promise<{ text: string; ratio: number }[]> {
  await page.waitForLoadState("networkidle");
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  const lines = await page.getByRole("region", { name: "Review" }).evaluate((region) => {
    const found: { text: string; color: string; x: number; y: number; width: number; height: number }[] = [];
    const walker = document.createTreeWalker(region, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const element = node.parentElement!;
      if (!node.textContent!.trim() || !element.checkVisibility({ visibilityProperty: true })) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      for (const r of range.getClientRects()) {
        if (r.width < 2) continue;
        found.push({ text: node.textContent!.trim().slice(0, 30), color: getComputedStyle(element).color, x: r.x + scrollX, y: r.y + scrollY, width: r.width, height: r.height });
      }
    }
    return found;
  });
  await page.addStyleTag({ content: "*, *::placeholder { color: transparent !important; text-decoration-color: transparent !important; caret-color: transparent !important; transition: none !important; }" });
  const shot = (await page.screenshot({ fullPage: true, animations: "disabled", scale: "css" })).toString("base64");
  return page.evaluate(
    async ({ lines, shot }) => {
      const image = new Image();
      image.src = `data:image/png;base64,${shot}`;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = image.width;
      canvas.height = image.height;
      const context = canvas.getContext("2d", { willReadFrequently: true })!;
      context.drawImage(image, 0, 0);
      const lum = (r: number, g: number, b: number) =>
        [r, g, b].reduce((sum, value, i) => {
          const s = value / 255;
          return sum + [0.2126, 0.7152, 0.0722][i] * (s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4);
        }, 0);
      return lines.map((line) => {
        const [r, g, b] = line.color.match(/[\d.]+/g)!.map(Number);
        const text = lum(r, g, b);
        const data = context.getImageData(Math.round(line.x), Math.round(line.y), Math.ceil(line.width), Math.ceil(line.height)).data;
        let worst = 21;
        for (let i = 0; i < data.length; i += 4) {
          const behind = lum(data[i], data[i + 1], data[i + 2]);
          worst = Math.min(worst, (Math.max(text, behind) + 0.05) / (Math.min(text, behind) + 0.05));
        }
        return { text: line.text, ratio: Math.round(worst * 100) / 100 };
      });
    },
    { lines, shot },
  );
}

test("text over the scene is at least 7:1, lit and unlit, on a phone and a desk", async ({ browser, page }) => {
  test.setTimeout(90_000);
  const setup = await setUp(browser, page, "Review contrast", THREE.slice(0, 2));
  const state = await page.context().storageState();
  for (const lamp of ["on", "off"]) {
    for (const width of [390, 1280]) {
      // bypassCSP only lets the test add the style that hides the text.
      const context = await browser.newContext({ storageState: state, viewport: { width, height: 900 }, bypassCSP: true, reducedMotion: "reduce" });
      const view = await context.newPage();
      const pictures: string[] = [];
      view.on("response", (r) => {
        if (r.request().resourceType() === "image" && !new URL(r.url()).pathname.startsWith("/files/")) pictures.push(r.url());
      });
      await view.goto(setup.path);
      await expect(stage(view)).toHaveAttribute("data-lamp", lamp);
      const lines = await worstContrast(view);
      expect(pictures.filter((url) => !url.endsWith(".ico")).length, "the scene's picture loaded").toBeGreaterThan(0);
      expect(lines.map((l) => l.text)).toContain(lamp === "on" ? "first.pdf" : "Nothing needs you");
      expect(lines.filter((l) => l.ratio < 7), `lamp ${lamp}, ${width}px`).toEqual([]);
      await context.close();
    }
    if (lamp === "on") {
      for (const name of ["first.pdf", "second.pdf"]) {
        await expect(lit(page)).toHaveText(name);
        await stage(page).getByRole("button", { name: "Approve" }).click();
        await expect(answered(page, name)).toBeVisible();
      }
    }
  }
  await setup.owner.close();
});
