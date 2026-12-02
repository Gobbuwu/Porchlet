import { writeFileSync } from "node:fs";
import type { BrowserContext, Page } from "@playwright/test";
import { fileItem, fileRows, openProject, upload } from "./support/files";
import { alertIn, readSession, signUpAndConfirm, supabaseEnv } from "./support/users";
import { expect, test, waitForHydration } from "./support/test";
import { createProject, createWorkspace, joinAsClient, logInAsAdmin, rpc, uniqueName } from "./support/workspaces";

// Issue #61, ADR 0036 decision 2 and ADR 0034: what a member sees when add_file refuses an upload
// for its size, its type, the workspace's quota or the member's hourly limit. Each refusal adds no
// row. The limits themselves are pinned in supabase/tests/database/130_upload_limits.test.sql.

const MIB = 1024 * 1024;
const CAP = 4 * MIB;
const QUOTA = 200_000_000;

const MESSAGES = {
  tooLarge: "This file is too big. Files can be up to 4 MB.",
  type: "This type of file can't be uploaded. Use a PDF, an Office or OpenDocument file, text, CSV, PNG, JPEG, WebP, GIF, MP3, MP4 or ZIP (zip anything else).",
  quota: "This workspace's 200 MB of file space is full. Delete files to make room.",
  rate: "You've uploaded 30 files in the last hour. Try again later.",
};

/** A workspace with one project, opened by its owner (the E2E admin); returns its ids. */
async function ownerProject(page: Page, tag: string): Promise<{ wid: string; projectId: string }> {
  await logInAsAdmin(page);
  const wid = await createWorkspace(page, uniqueName(tag));
  await createProject(page, "Limits");
  const path = await openProject(page, wid, "Limits");
  return { wid, projectId: path.split("/").pop()! };
}

/** add_file called straight through the API as the signed-in member: a row with no bytes. */
async function addFileDirectly(context: BrowserContext, projectId: string, sizeBytes: number, n: number) {
  for (let i = 0; i < n; i++) {
    const res = await rpc(context, "add_file", {
      p_project_id: projectId,
      p_name: `direct-${i}.zip`,
      p_size_bytes: sizeBytes,
      p_content_type: "application/zip",
    });
    expect(res.status, `add_file ${i + 1} of ${n}: ${await res.clone().text()}`).toBe(200);
  }
}

test("a file over 4 MiB is refused before it is sent, and one of exactly 4 MiB is taken", async ({ page, context }, testInfo) => {
  const { projectId } = await ownerProject(page, "Cap");
  await waitForHydration(page);
  const field = page.getByLabel("File", { exact: true });
  // Just over the cap, and over Next's 4300 kB body limit and the hosts' 4.5 MB (ADR 0036): the
  // field is invalid, so the form won't submit (checkValidity, which shows no browser popup). The
  // files are given by path: handing Firefox these sizes as in-memory buffers crashed its page in
  // CI (runs 46809916314 and 46810872686), with or without the Upload click.
  for (const size of [CAP + 1, 6_000_000]) {
    const path = testInfo.outputPath(`big-${size}.zip`);
    writeFileSync(path, Buffer.alloc(size, 1));
    await field.setInputFiles(path);
    await expect(field).toHaveJSProperty("validationMessage", MESSAGES.tooLarge);
    expect(await field.evaluate((input: HTMLInputElement) => input.form!.checkValidity())).toBe(false);
  }
  await expect(page.getByText("No files yet.")).toBeVisible();
  expect(await fileRows(context, projectId)).toEqual([]);

  await upload(page, "max.zip", "application/zip", Buffer.alloc(CAP, 1));
  await expect(page.getByRole("status")).toHaveText("File uploaded.");
  await expect(fileItem(page, "max.zip").getByRole("link", { name: "Download" })).toBeVisible();
});

test.describe("without JavaScript", () => {
  test.use({ javaScriptEnabled: false });

  test("a file over 4 MiB is refused by add_file with its message", async ({ page, context }) => {
    const { projectId } = await ownerProject(page, "Cap no JS");
    await upload(page, "big.zip", "application/zip", Buffer.alloc(CAP + 1, 1));
    await expect(alertIn(page)).toHaveText(MESSAGES.tooLarge);
    expect(await fileRows(context, projectId)).toEqual([]);
  });
});

test("SVG, HTML and XML files are refused by type", async ({ page, context }) => {
  const { projectId } = await ownerProject(page, "Types");
  const refused: [string, string, string][] = [
    ["logo.svg", "image/svg+xml", '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'],
    ["page.html", "text/html", "<!doctype html><script>alert(1)</script>"],
    ["data.xml", "application/xml", "<?xml version=\"1.0\"?><a/>"],
    ["data2.xml", "text/xml", "<?xml version=\"1.0\"?><a/>"],
  ];
  for (const [name, mimeType, body] of refused) {
    await upload(page, name, mimeType, Buffer.from(body));
    await expect(alertIn(page), name).toHaveText(MESSAGES.type);
  }
  await expect(page.getByText("No files yet.")).toBeVisible();
  expect(await fileRows(context, projectId)).toEqual([]);
});

test("types some systems use for listed formats are taken as the listed type", async ({ page, context }) => {
  const { projectId } = await ownerProject(page, "Aliases");
  await upload(page, "win.zip", "application/x-zip-compressed", Buffer.from("PK\x05\x06" + "\0".repeat(18), "binary"));
  await expect(page.getByRole("status")).toHaveText("File uploaded.");
  await upload(page, "song.mp3", "audio/mp3", Buffer.from("ID3"));
  // The status still says "File uploaded." from the first upload, so wait for the second file's
  // download link (a webkit run read the row while it was still storing, run 46811685217).
  await expect(fileItem(page, "song.mp3").getByRole("link", { name: "Download" })).toBeVisible();
  const res = await page.request.get(`/files/${(await fileRows(context, projectId))[0].id}`);
  expect(res.headers()["content-type"]).toBe("application/zip");
  const { url, key } = supabaseEnv();
  const { access_token } = await readSession(context);
  const types = await fetch(`${url}/rest/v1/files?project_id=eq.${projectId}&select=name,content_type,state&order=created_at`, {
    headers: { apikey: key, authorization: `Bearer ${access_token}` },
  });
  expect(await types.json()).toEqual([
    { name: "win.zip", content_type: "application/zip", state: "stored" },
    { name: "song.mp3", content_type: "audio/mpeg", state: "stored" },
  ]);
});

test("a workspace's 200 MB quota refuses the upload that would pass it", async ({ browser, page, context }) => {
  const { wid, projectId } = await ownerProject(page, "Quota");
  // Two clients fill the workspace through direct add_file calls (rows with no bytes, which count
  // toward the quota as any row does, ADR 0036), 24 and 23 files of 4 MiB, staying under 30 an hour.
  const clients: BrowserContext[] = [];
  for (const tag of ["quota-a", "quota-b"]) {
    const ctx = await browser.newContext();
    const user = await signUpAndConfirm(await ctx.newPage(), tag);
    await joinAsClient(context, ctx, wid, user.email);
    clients.push(ctx);
  }
  await addFileDirectly(clients[0], projectId, CAP, 24);
  await addFileDirectly(clients[1], projectId, CAP, 23);
  const room = QUOTA - 47 * CAP;

  const clientPage = clients[0].pages()[0];
  await openProject(clientPage, wid, "Limits");
  await upload(clientPage, "one-too-many.zip", "application/zip", Buffer.alloc(room + 1, 2));
  await expect(alertIn(clientPage)).toHaveText(MESSAGES.quota);
  // The owner is refused too: the quota is the workspace's.
  await upload(page, "owner.zip", "application/zip", Buffer.alloc(room + 1, 2));
  await expect(alertIn(page)).toHaveText(MESSAGES.quota);
  expect(await fileRows(context, projectId)).toHaveLength(47);
  // What still fits is taken.
  await upload(page, "fits.zip", "application/zip", Buffer.alloc(room, 2));
  await expect(page.getByRole("status")).toHaveText("File uploaded.");
  for (const ctx of clients) await ctx.close();
});

test("a member's 31st upload in an hour is refused", async ({ browser, page, context }) => {
  const { wid, projectId } = await ownerProject(page, "Rate");
  const client = await browser.newContext();
  const clientPage = await client.newPage();
  const user = await signUpAndConfirm(clientPage, "rate");
  await joinAsClient(context, client, wid, user.email);
  await addFileDirectly(client, projectId, 1, 30);

  await openProject(clientPage, wid, "Limits");
  await upload(clientPage, "late.txt", "text/plain", Buffer.from("one too many\n"));
  await expect(alertIn(clientPage)).toHaveText(MESSAGES.rate);
  expect(await fileRows(client, projectId)).toHaveLength(30);
  // The owner's own hourly count is separate.
  await upload(page, "owner.txt", "text/plain", Buffer.from("fine\n"));
  await expect(page.getByRole("status")).toHaveText("File uploaded.");
  await client.close();
});
