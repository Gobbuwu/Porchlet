import type { Browser, BrowserContext, Page } from "@playwright/test";
import { openProject, upload } from "@e2e/support/files";
import { enrolledUser, logInToChallenge, submitCode } from "@e2e/support/mfa";
import { answerFile } from "@e2e/support/review";
import { expect, test } from "@e2e/support/test";
import { signUpAndConfirm } from "@e2e/support/users";
import { addMember, createProject, createWorkspace, joinAsClient, logInAsAdmin, uniqueName } from "@e2e/support/workspaces";

// Issue #350, spec #299 D1, D9, D10: what a real phone showed on the client's review page.
// UI contract:
//   - `.wall` is the scene's picture, laid out whole: 390 by 760 up to 500px wide, else 1280 by 860.
//     The lamp and the frame are found in it by their place in the picture;
//   - `.piece` is where the waiting file hangs, in the frame.

const PDF = Buffer.from("%PDF-1.4\n");
const PHONE = { width: 390, lamp: { left: 102, right: 289, top: 111, bottom: 160 }, frameTop: 211 };
const DESK = { width: 1280, lamp: { left: 466, right: 814, top: 46, bottom: 94 }, frameTop: 149 };
const SIZES = [320, 384, 412, 500, 700, 1280].map((width) => ({ width, height: 832 }));

type State = Awaited<ReturnType<BrowserContext["storageState"]>>;
let long: { path: string; state: State };
let short: { path: string; state: State };

async function setUp(browser: Browser, workspace: string, project: string) {
  const admin = await (await browser.newContext()).newPage();
  await logInAsAdmin(admin);
  const wid = await createWorkspace(admin, workspace);
  await createProject(admin, project);
  await admin.context().close();
  // An owner of its own: every spec shares the admin's 30 uploads an hour, and this runs per worker.
  const user = await enrolledUser(browser, "layout-owner");
  const owner = await (await browser.newContext()).newPage();
  await logInToChallenge(owner, user);
  await submitCode(owner, user.factor.next());
  await expect(owner).toHaveURL(/\/w$/);
  await addMember(owner.context(), wid, "owner");
  const path = await openProject(owner, wid, project);
  await upload(owner, "first.pdf", "application/pdf", PDF);
  await expect(owner.getByRole("status")).toHaveText("File uploaded.");
  const client = await (await browser.newContext()).newPage();
  await signUpAndConfirm(client, "layout-client");
  await joinAsClient(client.context(), wid);
  await client.goto(path);
  await answerFile(client, "first.pdf", "Request changes", "Bigger logo");
  await expect(client.getByRole("heading", { level: 2, name: "Nothing needs you" })).toBeVisible();
  const state = await client.context().storageState();
  await owner.context().close();
  await client.context().close();
  return { path, state };
}

test.beforeAll(async ({ browser }) => {
  test.setTimeout(120_000);
  long = await setUp(browser, uniqueName("Northern lights photography and film studio"), "Autumn campaign photos for the web shop");
  short = await setUp(browser, uniqueName("Oak"), "Launch");
});

/** Runs `check` on the client's page at each size, and returns every problem it reported. */
async function problemsAt(browser: Browser, at: { path: string; state: State }, check: (page: Page) => Promise<string[]>) {
  const problems: string[] = [];
  for (const viewport of SIZES) {
    const context = await browser.newContext({ storageState: at.state, viewport, reducedMotion: "reduce" });
    const page = await context.newPage();
    await page.goto(`${at.path}?notice=decision-saved`);
    await expect(page.getByRole("region", { name: "Review" }).getByRole("status")).toHaveText("Decision saved.");
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    problems.push(...(await check(page)).map((p) => `${viewport.width}px: ${p}`));
    await context.close();
  }
  return problems;
}

for (const names of ["long", "short"] as const) {
  test(`with ${names} names and a message, words stay off the lamp and the file hangs in its frame`, async ({ browser }) => {
    const problems = await problemsAt(browser, names === "long" ? long : short, async (page) => {
      const picture = page.viewportSize()!.width <= 500 ? PHONE : DESK;
      return page.getByRole("region", { name: "Review" }).evaluate((stage, { width, lamp, frameTop }) => {
        const wall = stage.querySelector(".wall")?.getBoundingClientRect();
        if (!wall) return ["there is no .wall"];
        const unit = wall.width / width;
        const box = {
          left: wall.left + lamp.left * unit,
          right: wall.left + lamp.right * unit,
          top: wall.top + lamp.top * unit,
          bottom: wall.top + lamp.bottom * unit,
        };
        const found: string[] = [];
        for (const element of stage.querySelectorAll("header a, h1, [role=status]")) {
          const range = document.createRange();
          range.selectNodeContents(element);
          for (const r of range.getClientRects()) {
            if (r.right > box.left && r.left < box.right && r.bottom > box.top && r.top < box.bottom) {
              found.push(`"${element.textContent}" runs into the lamp`);
            }
          }
        }
        const off = stage.querySelector(".piece")!.getBoundingClientRect().top - (wall.top + frameTop * unit);
        if (Math.abs(off) > 5) found.push(`the file is ${off.toFixed(1)}px off its frame`);
        if (wall.left > 0.5 || wall.right < innerWidth - 0.5) found.push("the wall is narrower than the page");
        return found;
      }, picture);
    });
    expect(problems).toEqual([]);
  });
}

test("the wall darkens into the page below the words, with no edge", async ({ browser }) => {
  const problems = await problemsAt(browser, short, async (page) => {
    // A strip of the left margin, where no words stand.
    const from = await page.locator(".caption").evaluate((c) => c.getBoundingClientRect().top + scrollY);
    const to = await page.getByRole("region", { name: "Review" }).evaluate((s) => s.getBoundingClientRect().bottom + scrollY);
    const shot = (await page.screenshot({ fullPage: true, scale: "css", clip: { x: 2, y: from, width: 12, height: to - from } })).toString("base64");
    const rises = await page.evaluate(async (data) => {
      const image = new Image();
      image.src = `data:image/png;base64,${data}`;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = image.width;
      canvas.height = image.height;
      const context = canvas.getContext("2d", { willReadFrequently: true })!;
      context.drawImage(image, 0, 0);
      const rows = Array.from({ length: image.height }, (_, y) => {
        const row = context.getImageData(0, y, image.width, 1).data;
        return row.reduce((sum, value, i) => (i % 4 === 3 ? sum : sum + value), 0) / (image.width * 3);
      });
      // The darkest row so far against each later one: plaster's grain is about 1 of 255.
      let darkest = 255;
      let rise = 0;
      for (const row of rows) {
        darkest = Math.min(darkest, row);
        rise = Math.max(rise, row - darkest);
      }
      return rise;
    }, shot);
    return rises > 2 ? [`gets ${rises.toFixed(1)} of 255 lighter again`] : [];
  });
  expect(problems).toEqual([]);
});

test("a screen wider than the picture sees no edge at the wall's sides", async ({ browser }) => {
  const context = await browser.newContext({ storageState: short.state, viewport: { width: 1920, height: 900 }, reducedMotion: "reduce" });
  const page = await context.newPage();
  await page.goto(short.path);
  await expect(page.getByRole("region", { name: "Review" })).toHaveAttribute("data-lamp", "off");
  await page.waitForLoadState("networkidle");
  // Below the names and above the words, where only the wall and the frame stand.
  const shot = (await page.screenshot({ scale: "css", clip: { x: 0, y: 200, width: 1920, height: 300 } })).toString("base64");
  const step = await page.evaluate(async (data) => {
    const image = new Image();
    image.src = `data:image/png;base64,${data}`;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = image.width;
    canvas.height = image.height;
    const context = canvas.getContext("2d", { willReadFrequently: true })!;
    context.drawImage(image, 0, 0);
    const column = (x: number) => {
      const pixels = context.getImageData(x, 0, 4, image.height).data;
      return pixels.reduce((sum, value, i) => (i % 4 === 3 ? sum : sum + value), 0) / (4 * image.height * 3);
    };
    // The 1280px picture in the middle ends at 320 and 1600.
    return Math.max(Math.abs(column(322) - column(314)), Math.abs(column(1602) - column(1594)));
  }, shot);
  expect(step, "brightness step at the picture's side, of 255").toBeLessThan(2);
  await context.close();
});

test("the answers line up with the words above them, and a summary's label is in the middle", async ({ browser }) => {
  const problems = await problemsAt(browser, short, (page) =>
    page.getByRole("list", { name: "Answered files" }).getByRole("listitem", { name: "first.pdf" }).evaluate((item) => {
      const textBox = (element: Element) => {
        const range = document.createRange();
        range.selectNodeContents(element);
        return range.getBoundingClientRect();
      };
      const found: string[] = [];
      const answer = item.querySelector('ul[aria-label="Decisions"] > li')!;
      const indent = textBox(answer).left - textBox(item.querySelector("h3")!).left;
      if (Math.abs(indent) > 1) found.push(`the answer is indented ${indent.toFixed(1)}px`);
      if (getComputedStyle(answer).listStyleType !== "none") found.push("the answer has a bullet");
      const summary = item.querySelector("summary")!;
      const box = summary.getBoundingClientRect();
      const label = textBox(summary);
      const off = (label.top + label.bottom) / 2 - (box.top + box.bottom) / 2;
      if (Math.abs(off) > 1) found.push(`"${summary.textContent}" is ${off.toFixed(1)}px off the middle`);
      return found;
    }),
  );
  expect(problems).toEqual([]);
});
