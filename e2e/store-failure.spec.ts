import { fileItem, fileRows, objectExists, openProject, secretKey, upload } from "./support/files";
import { alertIn, supabaseEnv } from "./support/users";
import { expect, test } from "./support/test";
import { createProject, createWorkspace, logInAsAdmin, uniqueName } from "./support/workspaces";

// Issue #60, ADR 0036 decision 2 (threat model T14): a store that fails leaves the row storing
// with no object, never an object with no row, and the file is never served.
//
// Since #61, add_file refuses anything Storage would refuse (the same type list and cap), so a
// real store failure needs Storage to refuse what add_file accepted. This test lowers the
// bucket's size limit through Storage's own API, with the local stack's secret key, and puts it
// back after. It changes the one bucket every upload uses, so it runs in the "-cap" projects
// (playwright.config.ts), after every other spec of its browser, where nothing else uploads.

const LOW_LIMIT = 16; // bytes: Storage refuses the 64-byte file below; add_file accepts it

type Bucket = { public: boolean; file_size_limit: number | null; allowed_mime_types: string[] | null };

async function bucketApi(method: "GET" | "PUT", body?: Bucket): Promise<Bucket> {
  const { url } = supabaseEnv();
  const key = secretKey();
  const res = await fetch(`${url}/storage/v1/bucket/deliverables`, {
    method,
    headers: { apikey: key, authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  expect(res.status, `${method} bucket: ${await res.clone().text()}`).toBe(200);
  return (await res.json()) as Bucket;
}

test("a store that fails leaves the row storing with no object, and the file is never served", async ({ page, context }) => {
  await logInAsAdmin(page);
  const wid = await createWorkspace(page, uniqueName("Failing"));
  await createProject(page, "Refused");
  const projectPath = await openProject(page, wid, "Refused");
  const projectId = projectPath.split("/").pop()!;

  const before = await bucketApi("GET");
  const settings = { public: before.public, file_size_limit: before.file_size_limit, allowed_mime_types: before.allowed_mime_types };
  await bucketApi("PUT", { ...settings, file_size_limit: LOW_LIMIT });
  try {
    await upload(page, "refused.zip", "application/zip", Buffer.alloc(64, 7));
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

  await expect(fileItem(page, "refused.zip")).toContainText(/uploading|upload failed/);
  await expect(fileItem(page, "refused.zip").getByRole("link", { name: "Download" })).toHaveCount(0);
  const [row] = await fileRows(context, projectId);
  expect(row.state).toBe("storing");
  expect(await objectExists(row.object_path)).toBe(false);
  const res = await page.request.get(`/files/${row.id}`);
  expect(res.status()).toBe(409);
  expect(await res.text()).toMatch(/still uploading|upload failed/);
});
