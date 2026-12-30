import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import type { Browser, BrowserContext, Page } from "@playwright/test";
import { openProject, upload } from "@e2e/support/files";
import { enrolledUser, logInToChallenge } from "@e2e/support/mfa";
import { expect, randomIp, test } from "@e2e/support/test";
import { signUpAndConfirm } from "@e2e/support/users";
import { createProject, createWorkspace, joinAsClient, logInAsAdmin, uniqueName } from "@e2e/support/workspaces";

// Records what a browser loads on each page's first visit, for check.py (spec #299 D18). Every
// page under src/app must have a visit here; check.py fails on one that is missing.

const OUT = "page-weight-out";
const COUNTED = ["script", "stylesheet", "font", "image"];
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

type State = Awaited<ReturnType<BrowserContext["storageState"]>>;
type Entry = { route: string; path: string; name: string; files: { url: string; type: string; file: string }[] };

async function signedIn(browser: Browser, logIn: (page: Page) => Promise<unknown>): Promise<State> {
  const context = await browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": randomIp() } });
  await logIn(await context.newPage());
  const state = await context.storageState();
  await context.close();
  return state;
}

let bodies = 0;

// A fresh context per visit, so nothing is cached from the page before.
async function visit(browser: Browser, route: string, url: string, name: string, state?: State): Promise<Entry> {
  const context = await browser.newContext({ storageState: state, extraHTTPHeaders: { "x-forwarded-for": randomIp() } });
  // Next.js fetches the pages a link leads to ahead of a click; that is not this page's first load.
  await context.route("**/*", (r) => {
    const headers = r.request().headers();
    return headers["next-router-prefetch"] || headers["next-router-segment-prefetch"] ? r.abort() : r.continue();
  });
  const page = await context.newPage();
  const loading: Promise<Entry["files"][number]>[] = [];
  page.on("response", (response) => {
    const type = response.request().resourceType();
    if (!COUNTED.includes(type) || response.status() !== 200) return;
    const file = `bodies/${bodies++}`;
    loading.push(
      response.body().then((body) => {
        writeFileSync(`${OUT}/${file}`, body);
        return { url: response.url(), type, file };
      }),
    );
  });
  const response = await page.goto(url, { waitUntil: "networkidle" });
  expect(response?.status(), url).toBe(200);
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  const path = new URL(page.url()).pathname;
  const files = await Promise.all(loading);
  await context.close();
  return { route, path, name, files };
}

test("record every page's first load", async ({ browser }) => {
  test.setTimeout(180_000);
  rmSync(OUT, { recursive: true, force: true });
  mkdirSync(`${OUT}/bodies`, { recursive: true });

  let wid = "";
  let project = "";
  const owner = await signedIn(browser, async (page) => {
    await logInAsAdmin(page);
    wid = await createWorkspace(page, uniqueName("Weight"));
    const name = uniqueName("Project");
    await createProject(page, name);
    project = await openProject(page, wid, name);
    // A file that waits for the client, so the review page is measured with something to review.
    await upload(page, "work.png", "image/png", PNG);
    await expect(page.getByRole("status")).toHaveText("File uploaded.");
  });
  const client = await signedIn(browser, async (page) => {
    await signUpAndConfirm(page, "weight-client");
    await joinAsClient(page.context(), wid);
  });
  const user = await enrolledUser(browser, "weight-mfa");
  const challenged = await signedIn(browser, (page) => logInToChallenge(page, user));

  const workspace = `/w/${wid}`;
  const token = "0".repeat(64);
  const visits: [route: string, url: string, name: string, state?: State][] = [
    ["/", "/", "visitor"],
    ["/login", "/login", "visitor"],
    ["/signup", "/signup", "visitor"],
    ["/forgot", "/forgot", "visitor"],
    ["/setup", "/setup", "visitor"],
    ["/auth/confirm", `/auth/confirm?type=email&token_hash=${token}`, "visitor"],
    ["/mfa", "/mfa", "half logged in", challenged],
    ["/reset", "/reset", "client", client],
    ["/invite", `/invite?token=${token}`, "client", client],
    ["/settings", "/settings", "client", client],
    ["/w", "/w", "owner", owner],
    ["/w/[wid]", workspace, "owner", owner],
    ["/w/[wid]", workspace, "client", client],
    ["/w/[wid]/people", `${workspace}/people`, "owner", owner],
    ["/w/[wid]/people", `${workspace}/people`, "client", client],
    ["/w/[wid]/settings", `${workspace}/settings`, "owner", owner],
    ["/w/[wid]/p/[pid]", project, "owner", owner],
    ["/w/[wid]/p/[pid]", project, "client", client],
  ];
  const pages: Entry[] = [];
  for (const [route, url, name, state] of visits) pages.push(await visit(browser, route, url, name, state));
  writeFileSync(`${OUT}/measurement.json`, JSON.stringify({ pages }));
});
