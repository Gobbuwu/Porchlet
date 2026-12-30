import type { Page } from "@playwright/test";
import { expect, test } from "@e2e/support/test";
import { openProject, upload } from "@e2e/support/files";
import { png } from "@e2e/support/png";
import { signUpAndConfirm } from "@e2e/support/users";
import { createProject, createWorkspace, joinAsClient, logInAsAdmin, uniqueName } from "@e2e/support/workspaces";

// Found by eye at #309 (spec #299 D20: every button has a visible edge): two buttons with no space
// between their edges read as one broken control.

const GAP = 8;

/** Pairs of buttons or fields that sit one above the other with less than GAP pixels between them. */
const crowded = (page: Page) =>
  page.evaluate((gap) => {
    const boxes = [...document.querySelectorAll<HTMLElement>("button,summary,input:not([type=hidden]),select,textarea")]
      .filter((el) => el.checkVisibility({ visibilityProperty: true }))
      // A summary that is only a line of text has no edge to touch with.
      .filter((el) => el.tagName !== "SUMMARY" || parseFloat(getComputedStyle(el).borderTopWidth) > 0)
      .map((el) => ({ name: el.textContent?.trim() || el.getAttribute("name") || el.tagName, r: el.getBoundingClientRect() }));
    return boxes.flatMap((a) =>
      boxes
        .filter((b) => b !== a && b.r.top >= a.r.top + a.r.height / 2 && b.r.left < a.r.right && a.r.left < b.r.right)
        .filter((b) => b.r.top - a.r.bottom < gap)
        .map((b) => `"${a.name}" and "${b.name}": ${Math.round(b.r.top - a.r.bottom)}px apart`),
    );
  }, GAP);

test("#309 D20: buttons and fields keep space between them", async ({ browser }) => {
  test.slow();
  const owner = await (await browser.newContext()).newPage();
  await logInAsAdmin(owner);
  const wid = await createWorkspace(owner, uniqueName("Spacing"));
  await createProject(owner, "Spacing");
  const project = await openProject(owner, wid, "Spacing");
  await upload(owner, "work.png", "image/png", png(40, 30));
  await expect(owner.getByRole("status")).toHaveText("File uploaded.");
  const client = await (await browser.newContext()).newPage();
  await signUpAndConfirm(client, "spacing-client");
  await joinAsClient(client.context(), wid);

  const visits: [Page, string][] = [
    [client, "/reset"],
    [client, project],
    [owner, `/w/${wid}/settings`],
    [owner, `/w/${wid}/people`],
    [owner, `/w/${wid}`],
    [owner, project],
    [owner, "/settings"],
  ];
  const found: string[] = [];
  for (const width of [1280, 390]) {
    for (const [page, path] of visits) {
      await page.setViewportSize({ width, height: 800 });
      await page.goto(path);
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      found.push(...(await crowded(page)).map((pair) => `${path} at ${width}: ${pair}`));
    }
  }
  expect(found, "add space between these controls in the stylesheet (globals.css)").toEqual([]);
});
