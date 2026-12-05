import { mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { secretClient } from "./support/clients";
import { fileItem, fileRows, objectExists, openProject, upload } from "./support/files";
import { alertIn } from "./support/users";
import { expect, test } from "./support/test";
import { createProject, createWorkspace, logInAsAdmin, uniqueName } from "./support/workspaces";

// Issue #60, ADR 0036 decision 2 (threat model T14): a store that fails leaves the row storing
// with no object, never an object with no row, and the file is never served.
//
// Since #61, add_file refuses anything Storage would refuse (the same type list and cap), so a
// real store failure needs Storage to refuse what add_file accepted. This test takes video/mp4,
// which no other spec uploads, off the bucket's own list through Storage's bucket API with the
// local stack's secret key, uploads an MP4, and puts the list back. It runs in the "-cap" projects
// (playwright.config.ts), after the rest of its browser's specs; a lock directory keeps two
// browsers' copies of it, in one run against one stack, from overlapping.

const TAKEN_OFF = "video/mp4";
const LOCK = join(tmpdir(), "porchlet-e2e-bucket-lock");

async function withBucketLock<T>(fn: () => Promise<T>): Promise<T> {
  const deadline = Date.now() + 60_000;
  for (;;) {
    try {
      mkdirSync(LOCK);
      break;
    } catch {
      if (Date.now() > deadline) throw new Error(`bucket lock ${LOCK} held for over 60 s; remove it if stale`);
      await new Promise((r) => setTimeout(r, 200));
    }
  }
  try {
    return await fn();
  } finally {
    rmSync(LOCK, { recursive: true, force: true });
  }
}

type Bucket = { public: boolean; file_size_limit: number | null; allowed_mime_types: string[] | null };

async function bucketApi(method: "GET" | "PUT", body?: Bucket): Promise<Bucket> {
  const storage = secretClient().storage;
  if (method === "PUT") {
    const put = await storage.updateBucket("deliverables", {
      public: body!.public,
      fileSizeLimit: body!.file_size_limit,
      allowedMimeTypes: body!.allowed_mime_types,
    });
    expect(put.error, "PUT bucket").toBeNull();
  }
  const got = await storage.getBucket("deliverables");
  expect(got.error, "GET bucket").toBeNull();
  return got.data as unknown as Bucket;
}

test("a store that fails leaves the row storing with no object, and the file is never served", async ({ page, context }) => {
  await logInAsAdmin(page);
  const wid = await createWorkspace(page, uniqueName("Failing"));
  await createProject(page, "Refused");
  const projectPath = await openProject(page, wid, "Refused");
  const projectId = projectPath.split("/").pop()!;

  await withBucketLock(async () => {
    const before = await bucketApi("GET");
    const settings = { public: before.public, file_size_limit: before.file_size_limit, allowed_mime_types: before.allowed_mime_types };
    expect(settings.allowed_mime_types).toContain(TAKEN_OFF);
    await bucketApi("PUT", { ...settings, allowed_mime_types: settings.allowed_mime_types!.filter((t) => t !== TAKEN_OFF) });
    try {
      await upload(page, "refused.mp4", TAKEN_OFF, Buffer.alloc(64, 7));
      await expect(alertIn(page)).toHaveText("The upload failed. Try again.");
    } finally {
      await bucketApi("PUT", settings);
    }
    const after = await bucketApi("GET");
    expect([after.public, after.file_size_limit, after.allowed_mime_types]).toEqual([
      settings.public,
      settings.file_size_limit,
      settings.allowed_mime_types,
    ]);
  });

  await expect(fileItem(page, "refused.mp4")).toContainText(/uploading|upload failed/);
  await expect(fileItem(page, "refused.mp4").getByRole("link", { name: "Download" })).toHaveCount(0);
  const [row] = await fileRows(context, projectId);
  expect(row.state).toBe("storing");
  expect(await objectExists(row.object_path)).toBe(false);
  const res = await page.request.get(`/files/${row.id}`);
  expect(res.status()).toBe(409);
  expect(await res.text()).toMatch(/still uploading|upload failed/);
});
