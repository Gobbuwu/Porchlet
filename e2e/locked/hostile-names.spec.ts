import { fileItem, fileRows, openProject, PROJECT_URL, upload } from "@e2e/support/files";
import { alertIn } from "@e2e/support/users";
import { expect, test } from "@e2e/support/test";
import { createProject, createWorkspace, logInAsAdmin, uniqueName } from "@e2e/support/workspaces";

// Issue #64, spec #48 D4 and D10, US5, threat T9 (locked, ADR 0049; moves to e2e/ unchanged).
// Each hostile name is either refused by the text rule with the message below, or saved and then
// downloaded with exactly the Content-Disposition worked out here from RFC 6266 and RFC 8187
// (written out again, not imported from src/, so a bug in the app's helper can't cancel itself out).

const REFUSED = "That file name isn't allowed. Rename the file and try again."; // messages.ts "file-name-invalid"

function expectedDisposition(name: string): string {
  const fallback = [...name].map((c) => (/[\x20-\x7E]/.test(c) && c !== '"' && c !== "\\" ? c : "_")).join("");
  const attrChar = /[A-Za-z0-9!#$&+\-.^_`|~]/;
  const encoded = [...name]
    .map((c) => (attrChar.test(c) ? c : [...Buffer.from(c, "utf8")].map((b) => "%" + b.toString(16).toUpperCase().padStart(2, "0")).join("")))
    .join("");
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}

const SAVED = [
  'say "hi".txt', // quotes
  "back\\slash.txt", // backslash
  "it's (a) *star*.txt", // characters RFC 8187 must percent-encode
  "résumé 履歴書.txt", // non-ASCII
  "emoji \u{1F469}‍\u{1F4BB}.txt", // joiner sequence
  "100% done; really.txt", // percent and semicolon
];
const REFUSED_NAMES = [
  "line\r\nbreak.txt", // CR LF
  "invoice‮fdp.exe", // right-to-left override
  "para sep.txt", // paragraph separator
  "tab\there.txt", // control
  "ㅤhidden-start.txt", // invisible at the start
];

test.describe("hostile file names", () => {
  let wid = "";
  let projectId = "";
  test.beforeEach(async ({ page }) => {
    await logInAsAdmin(page);
    wid = await createWorkspace(page, uniqueName("Hostile"));
    await createProject(page, "Names");
    const path = await openProject(page, wid, "Names");
    projectId = path.match(PROJECT_URL)?.[1] ?? path.split("/").pop()!;
  });

  for (const name of SAVED) {
    test(`saved and downloaded under its exact name: ${JSON.stringify(name)}`, async ({ page, context }) => {
      await upload(page, name, "text/plain", Buffer.from("x\n"));
      await expect(page.getByRole("status")).toHaveText("File uploaded.");
      await expect(fileItem(page, name)).toBeVisible();
      const rows = await fileRows(context, projectId);
      expect(rows.map((r) => r.name)).toEqual([name]);
      const res = await page.request.get(`/files/${rows[0].id}`);
      expect(res.status()).toBe(200);
      expect(res.headers()["content-disposition"]).toBe(expectedDisposition(name));
      expect(res.headers()["x-content-type-options"]).toBe("nosniff");
      expect(res.headers()["cache-control"]).toBe("no-store");
    });
  }

  for (const name of REFUSED_NAMES) {
    test(`refused with a message, nothing stored: ${JSON.stringify(name)}`, async ({ page, context }) => {
      await upload(page, name, "text/plain", Buffer.from("x\n"));
      await expect(alertIn(page)).toHaveText(REFUSED);
      expect(await fileRows(context, projectId)).toEqual([]);
    });
  }
});
