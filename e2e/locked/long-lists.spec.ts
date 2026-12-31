import { randomUUID } from "node:crypto";
import type { BrowserContext, Page } from "@playwright/test";
import { readSession } from "@e2e/support/clients";
import { fileItem } from "@e2e/support/files";
import { literal, query } from "@e2e/support/pg-wire";
import { expect, test } from "@e2e/support/test";
import { signUpAndConfirm } from "@e2e/support/users";
import { createProject, createWorkspace, joinAsClient, logInAsAdmin, projectItem, uniqueName } from "@e2e/support/workspaces";

// Issue #343: what a project with many files, and a workspace with many members, must show. Rows are
// written as postgres: uploading this many files through the app would spend the hourly upload limit.

// More than one page of rows (supabase/config.toml max_rows is 1,000).
const FILES = 1100;
// More than fit in one address as a list of ids.
const MEMBERS = 300;

const fileName = (n: number) => `file ${String(n).padStart(4, "0")}.pdf`;

async function userId(context: BrowserContext): Promise<string> {
  const { access_token } = await readSession(context);
  return (JSON.parse(Buffer.from(access_token.split(".")[1], "base64url").toString("utf8")) as { sub: string }).sub;
}

/** A workspace and project of the instance admin, who `page` is signed in as. */
async function project(page: Page, tag: string) {
  await logInAsAdmin(page);
  const wid = await createWorkspace(page, uniqueName(tag));
  await createProject(page, "Launch");
  const href = await projectItem(page, "Launch").getByRole("link", { name: "Launch", exact: true }).getAttribute("href");
  return { wid, pid: href!.split("/").pop()!, path: href!, owner: await userId(page.context()) };
}

/** Stored files 1..`count`, a minute apart, oldest first; `uploader(n)` says who sent file n. */
async function addFiles(
  wid: string,
  pid: string,
  count: number,
  uploader: (n: number) => { kind: "deliverable" | "upload"; id: string },
) {
  const rows = Array.from({ length: count }, (_, i) => {
    const n = i + 1;
    const { kind, id } = uploader(n);
    const values = [wid, pid, kind, fileName(n), "application/pdf", 1, "stored", id].map(literal).join(", ");
    return `(${values}, now() - interval '1 minute' * ${count - n})`;
  });
  await query(
    `insert into public.files (workspace_id, project_id, kind, name, content_type, size_bytes, state, uploaded_by, created_at) values ${rows.join(", ")}`,
  );
}

const removeFiles = (wid: string) => query(`delete from public.files where workspace_id = ${literal(wid)}`);

/** A project with FILES files, deliverables (odd) and the client's uploads (even), the first one approved. */
async function longProject(page: Page, client: Page, tag: string) {
  const { wid, pid, path, owner } = await project(page, tag);
  const { email } = await signUpAndConfirm(client, "long-lists-client");
  await joinAsClient(client.context(), wid);
  const clientId = await userId(client.context());
  await addFiles(wid, pid, FILES, (n) =>
    n % 2 === 1 ? { kind: "deliverable", id: owner } : { kind: "upload", id: clientId },
  );
  await query(
    `insert into public.approvals (file_id, client_id, decision) select id, ${literal(clientId)}, 'approved' from public.files where project_id = ${literal(pid)} and name = ${literal(fileName(1))}`,
  );
  return { wid, pid, path, email };
}

test("an owner sees every file of a long project, with the client's decision", async ({ browser, page }) => {
  test.slow();
  const context = await browser.newContext();
  const { wid, path, email } = await longProject(page, await context.newPage(), "Long owner");
  try {
    const response = await page.goto(path);
    expect(response!.status()).toBe(200);
    await expect(page.getByRole("list", { name: "Files" }).locator(":scope > li")).toHaveCount(FILES);
    await expect(fileItem(page, fileName(FILES))).toBeVisible();
    await expect(fileItem(page, fileName(1)).getByRole("list", { name: "Decisions" }).getByRole("listitem")).toHaveText(
      `${email}: Approved`,
    );
  } finally {
    await removeFiles(wid);
    await context.close();
  }
});

test("a client sees the newest files of a long project and their own decision", async ({ browser, page }) => {
  test.slow();
  const context = await browser.newContext();
  const client = await context.newPage();
  const { wid, path } = await longProject(page, client, "Long client");
  try {
    const response = await client.goto(path);
    expect(response!.status()).toBe(200);
    const sent = client.getByRole("list", { name: "Files you sent" });
    await expect(sent.getByRole("listitem", { name: fileName(FILES), exact: true })).toBeVisible();
    const answered = client.getByRole("list", { name: "Answered files" });
    await expect(answered.getByRole("listitem", { name: fileName(1), exact: true })).toContainText("Your decision: Approved");
    const newestWaiting = fileName(FILES - 1);
    await client.getByRole("navigation", { name: "Also waiting" }).getByRole("link", { name: newestWaiting }).click();
    await expect(client.getByRole("list", { name: "Waiting files" }).getByRole("heading", { level: 2 })).toHaveText(newestWaiting);
  } finally {
    await removeFiles(wid);
    await context.close();
  }
});

test("a client of a large workspace sees the other members' names", async ({ browser, page }) => {
  test.slow();
  const context = await browser.newContext();
  const client = await context.newPage();
  const { wid, pid, path } = await project(page, "Many members");
  await signUpAndConfirm(client, "long-lists-client");
  await joinAsClient(client.context(), wid);

  const members = Array.from({ length: MEMBERS }, (_, i) => ({
    id: randomUUID(),
    name: `Member ${String(i + 1).padStart(3, "0")}`,
  }));
  const ids = members.map((m) => literal(m.id)).join(", ");
  try {
    await query(
      `insert into auth.users (instance_id, id, aud, role, email) values ${members
        .map((m) => `('00000000-0000-0000-0000-000000000000', ${literal(m.id)}, 'authenticated', 'authenticated', ${literal(`${m.id}@example.test`)})`)
        .join(", ")}`,
    );
    await query(
      `update public.profiles p set display_name = v.name from (values ${members
        .map((m) => `(${literal(m.id)}::uuid, ${literal(m.name)})`)
        .join(", ")}) as v (id, name) where p.id = v.id`,
    );
    await query(
      `insert into public.workspace_members (workspace_id, user_id, role) values ${members
        .map((m) => `(${literal(wid)}, ${literal(m.id)}, 'client')`)
        .join(", ")}`,
    );
    await addFiles(wid, pid, MEMBERS, (n) => ({ kind: "upload", id: members[n - 1].id }));

    await client.goto(`/w/${wid}/people`);
    for (const { name } of [members[0], members[MEMBERS - 1]]) {
      await expect(client.getByRole("listitem", { name, exact: true })).toBeVisible();
    }
    await expect(client.getByRole("listitem", { name: /^Member \d{3}$/ })).toHaveCount(MEMBERS);

    await client.goto(path);
    const others = client.getByRole("list", { name: "Other files" });
    for (const n of [1, MEMBERS]) {
      await expect(others.getByRole("listitem", { name: fileName(n), exact: true })).toContainText(`by ${members[n - 1].name}`);
    }
  } finally {
    await removeFiles(wid);
    await query(`delete from auth.users where id in (${ids})`);
    await context.close();
  }
});
