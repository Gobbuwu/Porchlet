import type { Browser, Page } from "@playwright/test";
import { fileItem, openProject, upload } from "@e2e/support/files";
import { enrolledUser, logInToChallenge, submitCode } from "@e2e/support/mfa";
import { headingAfterClick, recorded, recordMotion } from "@e2e/support/motion";
import { startSlowRest } from "@e2e/support/slow-rest";
import { expect, test } from "@e2e/support/test";
import { startUnavailableApp } from "@e2e/support/unavailable-app";
import { fillLogin, signUpAndConfirm } from "@e2e/support/users";
import { openSection } from "@e2e/support/workspace-pages";
import { addMember, createProject, createWorkspace, joinAsClient, logInAsAdmin, projectItem, uniqueName } from "@e2e/support/workspaces";

// M7 issue #308, spec #299 D10, D15, D22, ADR 0075: pages answer a click at once, movement, the door.
// UI contract:
//   - a click on a link shows the next page's heading before its data;
//   - movements are CSS animations: view transitions named "tab-light" (the light under the menu) and
//     "project-name-<id>" (a project's name travelling to its page), keyframes "glow" (a new
//     project), "fade-out" (an archived one) and "rattle" (the door, after a wrong password or code);
//   - the login and two-factor pages' door has data-door="shut". After an accepted login an overlay
//     with data-door="open" and data-length="long" or "short" covers the next page; logging out shows
//     one with data-door="close". A click or a key press removes it;
//   - on Approve the Review region's data-lamp is "dim" until the server answers;
//   - nothing above moves, and no overlay shows, with reduced motion.

const PDF = Buffer.from("%PDF-1.4\n");
const slowApp = async (delays: Record<string, number>, refused: string[] = []) => {
  const rest = await startSlowRest(delays, refused);
  const app = await startUnavailableApp(rest.url);
  return {
    url: app.url,
    stop: async () => {
      await app.stop();
      await rest.stop();
    },
  };
};

/** A workspace with two projects and a file in "Launch"; `page` is its owner, on /w. */
async function setUp(browser: Browser, page: Page, tag: string) {
  const admin = await browser.newContext();
  const adminPage = await admin.newPage();
  await logInAsAdmin(adminPage);
  const name = uniqueName(tag);
  const wid = await createWorkspace(adminPage, name);
  await createProject(adminPage, "Launch");
  await admin.close();
  const owner = await enrolledUser(browser, `${tag}-owner`);
  await logInToChallenge(page, owner);
  await submitCode(page, owner.factor.next());
  await expect(page).toHaveURL(/\/w$/);
  await addMember(page.context(), wid, "owner");
  const path = await openProject(page, wid, "Launch");
  await upload(page, "first.pdf", "application/pdf", PDF);
  await expect(fileItem(page, "first.pdf")).toBeVisible();
  return { wid, name, path, pid: path.split("/").pop()! };
}

async function tour(page: Page, origin: string, at: Awaited<ReturnType<typeof setUp>>) {
  await page.goto(`${origin}/w`);
  const times: Record<string, number> = {};
  times.projects = await headingAfterClick(page, page.getByRole("link", { name: at.name, exact: true }), 1, at.name);
  await expect(projectItem(page, "Launch")).toBeVisible();
  times.project = await headingAfterClick(page, projectItem(page, "Launch").getByRole("link", { name: "Launch", exact: true }), 1, "Launch");
  await expect(fileItem(page, "first.pdf")).toBeVisible();
  await page.getByRole("link", { name: at.name, exact: true }).click();
  await expect(projectItem(page, "Launch")).toBeVisible();
  const menu = page.getByRole("navigation", { name: "Workspace" });
  times.people = await headingAfterClick(page, menu.getByRole("link", { name: "People", exact: true }), 2, "Members");
  await expect(page.getByRole("list", { name: "Members" })).toBeVisible();
  times.settings = await headingAfterClick(page, menu.getByRole("link", { name: "Settings", exact: true }), 2, "Workspace settings");
  await expect(page.getByRole("button", { name: "Rename workspace" })).toBeVisible();
  times.workspaces = await headingAfterClick(page, page.getByRole("link", { name: "All workspaces" }), 1, "Workspaces");
  await expect(page.getByRole("list", { name: "Your workspaces" })).toBeVisible();
  times.account = await headingAfterClick(page, page.getByRole("link", { name: "Settings", exact: true }), 1, "Settings");
  await expect(page.getByRole("heading", { name: "Where you're signed in" })).toBeVisible();
  return times;
}

test("AC1: the next page's heading shows within 100 ms of a click while its data takes a second", async ({ browser, page }) => {
  test.setTimeout(90_000);
  const at = await setUp(browser, page, "instant");
  // The delayed reads are the pages' data, none of them what decides access to that page.
  const pages: [string, Record<string, number>][] = [
    ["projects", { "/rest/v1/projects": 1000 }],
    ["project", { "/rest/v1/files": 1000 }],
    ["people", { "/rest/v1/invitations": 1000 }],
    ["workspaces", { "/rest/v1/rpc/is_instance_admin": 1000 }],
    ["account", { "/rest/v1/rpc/list_sessions": 1000 }],
  ];
  const app = await slowApp(Object.assign({}, ...pages.map(([, delay]) => delay)));
  try {
    const times = await tour(page, app.url, at);
    for (const [name, ms] of Object.entries(times)) expect(ms, `${name}: heading after ${Math.round(ms)} ms`).toBeLessThan(100);
  } finally {
    await app.stop();
  }
});

test("AC2: the movements run and the security policy reports nothing", async ({ browser, page }) => {
  test.setTimeout(90_000);
  await recordMotion(page);
  const at = await setUp(browser, page, "motion");
  // The pages' data is held back a second: the browser photographs the old page on its next frame,
  // and on a loaded machine a page that answers at once can replace it first, so there is nothing to
  // move from (seen in CI on #339, reproduced by delaying that photograph).
  const app = await slowApp({ "/rest/v1/files": 1000, "/rest/v1/invitations": 1000 });
  try {
    await page.goto(`${app.url}/w/${at.wid}`);
    await projectItem(page, "Launch").getByRole("link", { name: "Launch", exact: true }).click();
    await expect(fileItem(page, "first.pdf")).toBeVisible();
    await expect.poll(async () => (await recorded(page)).animations.map((a) => a.pseudo).join()).toContain(`(project-name-${at.pid})`);
    await page.getByRole("link", { name: at.name, exact: true }).click();
    await openSection(page, "People");
    await expect.poll(async () => (await recorded(page)).animations.map((a) => a.pseudo).join()).toContain("(tab-light)");
    await openSection(page, "Projects");
    await createProject(page, "Second");
    await expect.poll(async () => (await recorded(page)).animations.map((a) => a.name)).toContain("glow");
    const second = projectItem(page, "Second");
    await second.locator("summary", { hasText: "Edit project" }).click();
    await second.getByRole("button", { name: "Archive" }).click();
    await expect.poll(async () => (await recorded(page)).animations.map((a) => a.name)).toContain("fade-out");
    for (const a of (await recorded(page)).animations) expect(a.duration, `${a.name} ${a.pseudo}`).toBeLessThanOrEqual(1200);
    for (const a of (await recorded(page)).animations.filter((a) => a.pseudo.includes("view-transition"))) {
      expect(a.duration, `${a.name} ${a.pseudo}`).toBeLessThanOrEqual(320);
    }
    expect((await recorded(page)).violations).toEqual([]);
  } finally {
    await app.stop();
  }
});

test("AC3: with reduced motion nothing animates and no door opens", async ({ browser, page }) => {
  test.setTimeout(90_000);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await recordMotion(page);
  const user = await signUpAndConfirm(page, "still");
  await page.getByRole("button", { name: "Log out" }).click();
  await expect(page.locator('[data-door="shut"]:visible')).toBeVisible();
  await fillLogin(page, user.email, "wrong-password-123");
  await expect(page.locator('main [role="alert"]:visible')).toBeVisible();
  await fillLogin(page, user.email, user.password);
  await expect(page).toHaveURL(/\/w$/);
  const at = await setUp(browser, await (await browser.newContext()).newPage(), "still");
  await joinAsClient(page.context(), at.wid);
  await page.goto(`/w/${at.wid}`);
  await projectItem(page, "Launch").getByRole("link", { name: "Launch", exact: true }).click();
  await expect(page.getByRole("region", { name: "Review" })).toBeVisible();
  await page.getByRole("button", { name: "Approve" }).click();
  await expect(page.getByRole("heading", { name: "Nothing needs you" })).toBeVisible();
  const { animations, doors } = await recorded(page);
  expect(animations.filter((a) => a.duration > 1)).toEqual([]);
  expect(doors).toEqual([]);
});

test("AC5: the door opens only for an accepted login, ends on a key or click, and is short the second time", async ({ browser, page }) => {
  test.setTimeout(60_000);
  const setup = await (await browser.newContext()).newPage();
  const user = await signUpAndConfirm(setup, "door");
  const app = await slowApp({ "/auth/v1/token": 1500 });
  try {
    await recordMotion(page);
    await page.goto(`${app.url}/login`);
    await expect(page.locator('[data-door="shut"]:visible')).toBeVisible();
    await fillLogin(page, user.email, "wrong-password-123");
    await expect(page.locator('main [role="alert"]:visible')).toBeVisible();
    await expect.poll(async () => (await recorded(page)).animations.map((a) => a.name)).toContain("rattle");
    expect((await recorded(page)).doors).toEqual([]);

    const overlay = page.locator('[data-door="open"]');
    await fillLogin(page, user.email, user.password);
    // The server is still checking the password: the door stays shut.
    await page.waitForTimeout(800);
    await expect(overlay).toHaveCount(0);
    await expect(overlay).toHaveAttribute("data-length", "long");
    await expect(overlay).toHaveCount(0);
    await expect(page).toHaveURL(/\/w$/);
    const [first] = (await recorded(page)).doors;
    expect(first.goneAt! - first.shownAt).toBeGreaterThan(900);
    expect(first.goneAt! - first.shownAt).toBeLessThan(2000);

    await page.getByRole("button", { name: "Log out" }).click();
    // Logging out loads a new document: the record can't be read until it is there.
    await expect(page).toHaveURL(/\/login/);
    await expect.poll(async () => (await recorded(page)).doors.map((d) => d.door)).toContain("close");
    await fillLogin(page, user.email, user.password);
    await expect(overlay).toHaveAttribute("data-length", "short");
    await page.keyboard.press("Escape");
    await expect(overlay).toHaveCount(0, { timeout: 250 });

    // More than 12 hours later, as far as this browser's stored time says.
    await page.evaluate(() => {
      for (const [key, value] of Object.entries(localStorage)) {
        if (Number(value) > 1_000_000_000_000) localStorage.setItem(key, String(Number(value) - 13 * 60 * 60 * 1000));
      }
    });
    await page.getByRole("button", { name: "Log out" }).click();
    await fillLogin(page, user.email, user.password);
    await expect(overlay).toHaveAttribute("data-length", "long");
    await overlay.click();
    await expect(overlay).toHaveCount(0, { timeout: 250 });
    expect((await recorded(page)).violations).toEqual([]);
  } finally {
    await app.stop();
  }
});

test("AC5: with two-factor sign-in the door waits for the right code", async ({ browser, page }) => {
  const user = await enrolledUser(browser, "door-code");
  await recordMotion(page);
  await logInToChallenge(page, user);
  await expect(page.locator('[data-door="shut"]:visible')).toBeVisible();
  const right = user.factor.next();
  await submitCode(page, right === "000000" ? "000001" : "000000");
  await expect(page.locator('main [role="alert"]:visible')).toBeVisible();
  await expect.poll(async () => (await recorded(page)).animations.map((a) => a.name)).toContain("rattle");
  expect((await recorded(page)).doors).toEqual([]);
  await submitCode(page, right);
  await expect.poll(async () => (await recorded(page)).doors.map((d) => d.door)).toEqual(["open"]);
});

test("D10: Approve dims the lamp before the server replies, and a refusal brings the file back", async ({ browser, page }) => {
  test.setTimeout(90_000);
  const at = await setUp(browser, await (await browser.newContext()).newPage(), "lamp");
  await signUpAndConfirm(page, "lamp-client");
  await joinAsClient(page.context(), at.wid);
  const app = await slowApp({ "/rest/v1/rpc/set_approval": 1500 }, ["/rest/v1/rpc/set_approval"]);
  try {
    await page.goto(`${app.url}${at.path}`);
    const stage = page.getByRole("region", { name: "Review" });
    await expect(stage).toHaveAttribute("data-lamp", "on");
    await stage.getByRole("button", { name: "Approve" }).click();
    await expect(stage).toHaveAttribute("data-lamp", "dim", { timeout: 500 });
    await expect(stage).toHaveAttribute("data-lamp", "on", { timeout: 5000 });
    await expect(stage.getByRole("heading", { level: 2 })).toHaveText("first.pdf");
    await expect(stage.getByRole("alert")).toBeVisible();
  } finally {
    await app.stop();
  }
});
