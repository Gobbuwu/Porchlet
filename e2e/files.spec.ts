import { readFileSync } from "node:fs";
import type { BrowserContext, Page } from "@playwright/test";
import { alertIn, readSession, signUpAndConfirm, supabaseEnv } from "./support/users";
import { expect, test } from "./support/test";
import { createProject, createWorkspace, joinAsClient, logInAsAdmin, projectItem, uniqueName } from "./support/workspaces";

// Issue #60, ADR 0036: the first storage slice. An owner delivers a file and a client downloads it;
// a client uploads one and the owner downloads it; nobody outside the workspace gets the file or
// learns it exists (threat model T1); and a store that fails leaves a storing row with no object,
// never an object with no row (T14).

const PROJECT_URL = /\/w\/[0-9a-f-]{36}\/p\/([0-9a-f-]{36})(\?.*)?$/;
const FILE_HREF = /^\/files\/[0-9a-f-]{36}$/;

/** Opens the project's page from its workspace page; returns the project page's path. */
async function openProject(page: Page, workspaceId: string, name: string): Promise<string> {
  await page.goto(`/w/${workspaceId}`);
  await projectItem(page, name).getByRole("link", { name, exact: true }).click();
  await expect(page).toHaveURL(PROJECT_URL);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(name);
  return new URL(page.url()).pathname;
}

async function upload(page: Page, name: string, mimeType: string, buffer: Buffer) {
  await page.getByLabel("File", { exact: true }).setInputFiles({ name, mimeType, buffer });
  await page.getByRole("button", { name: "Upload file" }).click();
}

const fileItem = (page: Page, name: string) =>
  page.getByRole("list", { name: "Files" }).getByRole("listitem", { name, exact: true });

/** Downloads the listed file through its link; returns the name the browser was given and the bytes. */
async function download(page: Page, name: string): Promise<{ filename: string; bytes: Buffer }> {
  const link = fileItem(page, name).getByRole("link", { name: "Download" });
  await expect(link).toHaveAttribute("href", FILE_HREF);
  const [file] = await Promise.all([page.waitForEvent("download"), link.click()]);
  const path = await file.path();
  return { filename: file.suggestedFilename(), bytes: readFileSync(path) };
}

// The local stack's secret key, from the .env.local that scripts/e2e/write-env.sh writes: only the
// test reads Storage behind the app's back, to show what is (not) there.
function secretKey(): string {
  const line = readFileSync(".env.local", "utf8")
    .split("\n")
    .find((l) => l.startsWith("SUPABASE_SECRET_KEY="));
  if (!line) throw new Error("no SUPABASE_SECRET_KEY in .env.local: run scripts/e2e/write-env.sh");
  return line.slice("SUPABASE_SECRET_KEY=".length).trim();
}

async function objectExists(path: string): Promise<boolean> {
  const { url } = supabaseEnv();
  const key = secretKey();
  const res = await fetch(`${url}/storage/v1/object/info/deliverables/${path}`, {
    headers: { apikey: key, authorization: `Bearer ${key}` },
  });
  if (res.ok) return true;
  const body = await res.text();
  // storage-api answers a missing object with 400 and statusCode 404 in the body, or 404.
  if (res.status === 404 || /"statusCode"\s*:\s*"?404/.test(body)) return false;
  throw new Error(`object info failed: ${res.status} ${body}`);
}

/** The signed-in user's view of the project's file rows, through RLS. */
async function fileRows(context: BrowserContext, projectId: string) {
  const { url, key } = supabaseEnv();
  const { access_token } = await readSession(context);
  const res = await fetch(
    `${url}/rest/v1/files?project_id=eq.${projectId}&select=id,name,state,object_path,kind&order=created_at`,
    { headers: { apikey: key, authorization: `Bearer ${access_token}` } },
  );
  expect(res.status).toBe(200);
  return (await res.json()) as { id: string; name: string; state: string; object_path: string; kind: string }[];
}

test("an owner delivers a file and a client downloads it; a client uploads one and the owner downloads it", async ({
  browser,
  page,
  context,
}) => {
  const owner = await browser.newContext();
  const ownerPage = await owner.newPage();
  await logInAsAdmin(ownerPage);
  const wid = await createWorkspace(ownerPage, uniqueName("Files"));
  await createProject(ownerPage, "Launch");
  const client = await signUpAndConfirm(page, "files-client");
  await joinAsClient(owner, context, wid, client.email);

  const projectPath = await openProject(ownerPage, wid, "Launch");
  const projectId = projectPath.match(PROJECT_URL)?.[1] ?? projectPath.split("/").pop()!;
  await expect(ownerPage.getByText("No files yet.")).toBeVisible();
  const brief = Buffer.from("%PDF-1.4\n% the owner's brief\n");
  await upload(ownerPage, "brief.pdf", "application/pdf", brief);
  await expect(ownerPage.getByRole("status")).toHaveText("File uploaded.");
  await expect(fileItem(ownerPage, "brief.pdf")).toContainText("deliverable");

  await openProject(page, wid, "Launch");
  const got = await download(page, "brief.pdf");
  expect(got.filename).toBe("brief.pdf");
  expect(got.bytes.equals(brief)).toBe(true);

  const notes = Buffer.from("notes from the client\n");
  await upload(page, "notes.txt", "text/plain", notes);
  await expect(page.getByRole("status")).toHaveText("File uploaded.");
  await expect(fileItem(page, "notes.txt")).toContainText("from a client");

  await ownerPage.reload();
  const back = await download(ownerPage, "notes.txt");
  expect(back.filename).toBe("notes.txt");
  expect(back.bytes.equals(notes)).toBe(true);

  // Both rows are stored, with objects at their paths; kind came from the role.
  const rows = await fileRows(owner, projectId);
  expect(rows.map((r) => [r.name, r.kind, r.state])).toEqual([
    ["brief.pdf", "deliverable", "stored"],
    ["notes.txt", "upload", "stored"],
  ]);
  for (const r of rows) expect(await objectExists(r.object_path)).toBe(true);

  // The download is an attachment that can't run in Porchlet's origin (ADR 0036 decision 4).
  const res = await page.request.get(`/files/${rows[0].id}`);
  expect(res.status()).toBe(200);
  const headers = res.headers();
  expect(headers["content-type"]).toBe("application/pdf");
  expect(headers["content-disposition"]).toBe(`attachment; filename="brief.pdf"; filename*=UTF-8''brief.pdf`);
  expect(headers["x-content-type-options"]).toBe("nosniff");
  expect(headers["content-security-policy"]).toBe("sandbox; default-src 'none'; frame-ancestors 'none'");
  expect(headers["cache-control"]).toBe("no-store");
  await owner.close();
});

test("an outsider and another workspace's client get 404 for a file and its project", async ({ browser, page, context }) => {
  const owner = await browser.newContext();
  const ownerPage = await owner.newPage();
  await logInAsAdmin(ownerPage);
  const wid = await createWorkspace(ownerPage, uniqueName("Private files"));
  await createProject(ownerPage, "Secret");
  const projectPath = await openProject(ownerPage, wid, "Secret");
  await upload(ownerPage, "secret.txt", "text/plain", Buffer.from("secret\n"));
  await expect(ownerPage.getByRole("status")).toHaveText("File uploaded.");
  const href = await fileItem(ownerPage, "secret.txt").getByRole("link", { name: "Download" }).getAttribute("href");
  expect(href).toMatch(FILE_HREF);

  // A client of another workspace of the same owner.
  const other = await createWorkspace(ownerPage, uniqueName("Other"));
  const otherClient = await signUpAndConfirm(page, "files-other");
  await joinAsClient(owner, context, other, otherClient.email);
  expect((await page.request.get(href!)).status()).toBe(404);
  await page.goto(projectPath);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Page not found");

  // Someone in no workspace.
  const outsider = await browser.newContext();
  const outsiderPage = await outsider.newPage();
  await signUpAndConfirm(outsiderPage, "files-outsider");
  expect((await outsiderPage.request.get(href!)).status()).toBe(404);
  // An id that names no file gets the same answer, so the answer says nothing about existence.
  expect((await outsiderPage.request.get("/files/00000000-0000-4000-8000-000000000000")).status()).toBe(404);
  expect((await outsiderPage.request.get("/files/not-a-uuid")).status()).toBe(404);
  await outsider.close();
  await owner.close();
});

test("a store that fails leaves the row storing with no object, and the file is never served", async ({ page, context }) => {
  await logInAsAdmin(page);
  const wid = await createWorkspace(page, uniqueName("Failing"));
  await createProject(page, "Big");
  const projectPath = await openProject(page, wid, "Big");
  const projectId = projectPath.split("/").pop()!;

  // One byte over the bucket's 4 MiB limit: the app takes it (the cap in add_file is #61's), and
  // Storage refuses to store it, a real store failure with no test hook.
  await upload(page, "too-big.bin", "application/zip", Buffer.alloc(4 * 1024 * 1024 + 1, 7));
  await expect(alertIn(page)).toHaveText("The upload failed. Try again.");
  await expect(fileItem(page, "too-big.bin")).toContainText(/uploading|upload failed/);
  await expect(fileItem(page, "too-big.bin").getByRole("link", { name: "Download" })).toHaveCount(0);

  const [row] = await fileRows(context, projectId);
  expect(row.state).toBe("storing");
  expect(await objectExists(row.object_path)).toBe(false);
  const res = await page.request.get(`/files/${row.id}`);
  expect(res.status()).toBe(409);
  expect(await res.text()).toMatch(/still uploading|upload failed/);
});
