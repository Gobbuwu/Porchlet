import { readFileSync } from "node:fs";
import type { BrowserContext, Page } from "@playwright/test";
import { secretClient, userClient } from "./clients";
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

export async function objectExists(path: string): Promise<boolean> {
  // storage-js answers a missing object with false and throws on any other failure.
  const { data, error } = await secretClient().storage.from("deliverables").exists(path);
  if (typeof data !== "boolean") throw new Error(`object exists failed: ${JSON.stringify(error)}`);
  return data;
}

/** The signed-in user's view of the project's file rows, through RLS. */
export async function fileRows(context: BrowserContext, projectId: string) {
  const res = await (await userClient(context))
    .from("files")
    .select("id,name,state,object_path,kind")
    .eq("project_id", projectId)
    .order("created_at");
  expect(res.status, JSON.stringify(res.error)).toBe(200);
  return res.data as { id: string; name: string; state: string; object_path: string; kind: string }[];
}
