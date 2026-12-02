import { readFileSync } from "node:fs";
import type { BrowserContext, Page } from "@playwright/test";
import { readSession, supabaseEnv } from "./users";
import { expect } from "./test";
import { projectItem } from "./workspaces";

// What the file specs share (issues #60, #61): opening a project, uploading through the form,
// reading the listed files, and looking at Storage and the rows behind the app's back.

export const PROJECT_URL = /\/w\/[0-9a-f-]{36}\/p\/([0-9a-f-]{36})(\?.*)?$/;
export const FILE_HREF = /^\/files\/[0-9a-f-]{36}$/;

/** Opens the project's page from its workspace page; returns the project page's path. */
export async function openProject(page: Page, workspaceId: string, name: string): Promise<string> {
  await page.goto(`/w/${workspaceId}`);
  await projectItem(page, name).getByRole("link", { name, exact: true }).click();
  await expect(page).toHaveURL(PROJECT_URL);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(name);
  return new URL(page.url()).pathname;
}

export async function upload(page: Page, name: string, mimeType: string, buffer: Buffer) {
  await page.getByLabel("File", { exact: true }).setInputFiles({ name, mimeType, buffer });
  await page.getByRole("button", { name: "Upload file" }).click();
}

export const fileItem = (page: Page, name: string) =>
  page.getByRole("list", { name: "Files" }).getByRole("listitem", { name, exact: true });

/** Downloads the listed file through its link; returns the name the browser was given and the bytes. */
export async function download(page: Page, name: string): Promise<{ filename: string; bytes: Buffer }> {
  const link = fileItem(page, name).getByRole("link", { name: "Download" });
  await expect(link).toHaveAttribute("href", FILE_HREF);
  const [file] = await Promise.all([page.waitForEvent("download"), link.click()]);
  const path = await file.path();
  return { filename: file.suggestedFilename(), bytes: readFileSync(path) };
}

// The local stack's secret key, from the .env.local that scripts/e2e/write-env.sh writes: only the
// test reads Storage behind the app's back, to show what is (not) there.
export function secretKey(): string {
  const line = readFileSync(".env.local", "utf8")
    .split("\n")
    .find((l) => l.startsWith("SUPABASE_SECRET_KEY="));
  if (!line) throw new Error("no SUPABASE_SECRET_KEY in .env.local: run scripts/e2e/write-env.sh");
  return line.slice("SUPABASE_SECRET_KEY=".length).trim();
}

export async function objectExists(path: string): Promise<boolean> {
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
export async function fileRows(context: BrowserContext, projectId: string) {
  const { url, key } = supabaseEnv();
  const { access_token } = await readSession(context);
  const res = await fetch(
    `${url}/rest/v1/files?project_id=eq.${projectId}&select=id,name,state,object_path,kind&order=created_at`,
    { headers: { apikey: key, authorization: `Bearer ${access_token}` } },
  );
  expect(res.status).toBe(200);
  return (await res.json()) as { id: string; name: string; state: string; object_path: string; kind: string }[];
}
