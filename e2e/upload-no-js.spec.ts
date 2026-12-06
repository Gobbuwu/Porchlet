import { download, fileItem, fileRows, objectExists, openProject, PROJECT_URL, upload } from "./support/files";
import { expect, test } from "./support/test";
import { createProject, createWorkspace, logInAsAdmin, uniqueName } from "./support/workspaces";

// Issue #116 (spec #104, US13): a successful upload with JavaScript off. The form posts as a plain
// HTML form (ADR 0018); the owner's file lists as stored and downloads with the same bytes.
// e2e/upload-limits.spec.ts covers the no-JS refusal; this is the other half.
//
// characterization (docs/process.md): passes on main; mutation tried: making the action ignore the
// file field (so it stores nothing, or an empty file) makes it fail. Unverified: not run locally
// (no free local stack in the authoring session); the run is left to CI.

test.describe("without JavaScript", () => {
  test.use({ javaScriptEnabled: false });

  test("an owner uploads a PDF, it lists as stored, and it downloads with the same bytes", async ({ page, context }) => {
    await logInAsAdmin(page);
    const wid = await createWorkspace(page, uniqueName("Upload no JS"));
    await createProject(page, "No JS");
    const projectPath = await openProject(page, wid, "No JS");
    const projectId = projectPath.match(PROJECT_URL)?.[1] ?? projectPath.split("/").pop()!;
    await expect(page.getByText("No files yet.")).toBeVisible();

    const pdf = Buffer.from("%PDF-1.4\n% uploaded without JavaScript\n");
    await upload(page, "plain.pdf", "application/pdf", pdf);
    await expect(page.getByRole("status")).toHaveText("File uploaded.");
    await expect(fileItem(page, "plain.pdf")).toContainText("deliverable");

    const rows = await fileRows(context, projectId);
    expect(rows.map((r) => [r.name, r.kind, r.state])).toEqual([["plain.pdf", "deliverable", "stored"]]);
    expect(await objectExists(rows[0].object_path)).toBe(true);

    const got = await download(page, "plain.pdf");
    expect(got.filename).toBe("plain.pdf");
    expect(got.bytes.equals(pdf)).toBe(true);
  });
});
