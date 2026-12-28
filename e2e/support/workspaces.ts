import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, type BrowserContext, type Page } from "@playwright/test";
import { upgradeToAal2, withAdminLoginLock } from "./admin-mfa";
import { readSession, userClient } from "./clients";
import { literal, query } from "./pg-wire";
import { fillLogin } from "./users";

// The instance admin that scripts/e2e/make-admin.sh made for this stack (decision D4). Only the
// admin can create workspaces, so every workspace test logs in as it; it owns each test's
// workspaces, which have unique names, so tests can still run in parallel.
export function adminUser(): { email: string; password: string } {
  let text: string;
  try {
    text = readFileSync(".env.e2e-admin", "utf8");
  } catch {
    throw new Error("no .env.e2e-admin: run scripts/e2e/make-admin.sh against the local stack first");
  }
  const env = Object.fromEntries(
    text
      .split("\n")
      .filter((l) => l.includes("="))
      .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1).trim()]),
  );
  return { email: env.E2E_ADMIN_EMAIL, password: env.E2E_ADMIN_PASSWORD };
}

export async function logInAsAdmin(page: Page) {
  const admin = adminUser();
  await withAdminLoginLock(async () => {
    await page.goto("/login");
    await fillLogin(page, admin.email, admin.password);
    // The admin has a factor, so the login lands on /w, or on /mfa once the challenge page
    // exists (#111). Either way the session is AAL1; owner actions need AAL2 (ADR 0050).
    await expect(page).toHaveURL(/\/(w|mfa\?next=%2Fw)$/);
    await upgradeToAal2(page.context(), new URL(page.url()).origin);
    if (!/\/w$/.test(page.url())) {
      await page.goto("/w");
      await expect(page).toHaveURL(/\/w$/);
    }
  });
  return admin;
}

export const uniqueName = (tag: string) => `${tag} ${randomBytes(4).toString("hex")}`;

const WORKSPACE_URL = /\/w\/([0-9a-f-]{36})(\?.*)?$/;

/** Creates a workspace from /w as the signed-in admin; returns its id. */
export async function createWorkspace(page: Page, name: string): Promise<string> {
  await page.goto("/w");
  await page.getByLabel("Workspace name").fill(name);
  await page.getByRole("button", { name: "Create workspace" }).click();
  await expect(page).toHaveURL(WORKSPACE_URL);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(name);
  return page.url().match(WORKSPACE_URL)![1];
}

export async function createProject(page: Page, name: string) {
  await page.getByLabel("Project name").fill(name);
  await page.getByRole("button", { name: "Create project" }).click();
  await expect(page.getByRole("status")).toHaveText("Project created.");
  await expect(projectItem(page, name)).toBeVisible();
}

export const projectItem = (page: Page, name: string) =>
  page.getByRole("list", { name: "Projects", exact: true }).getByRole("listitem", { name, exact: true });

// Calls a function through the REST API as the browser's signed-in user: `status` is the HTTP
// status, `error` the API's error body, `data` the rows.
export async function rpc(context: BrowserContext, fn: string, args: Record<string, unknown>) {
  return (await userClient(context)).rpc(fn, args);
}

// Adds a membership row for the signed-in user of `context`, as postgres: test setup only. The secret
// key can't write tables, on a hosted project or here (ADR 0063, #269), so this goes through SQL.
export async function addMember(context: BrowserContext, workspaceId: string, role: "owner" | "client") {
  const { access_token } = await readSession(context);
  const userId = (JSON.parse(Buffer.from(access_token.split(".")[1], "base64url").toString("utf8")) as { sub: string }).sub;
  await query(
    `insert into public.workspace_members (workspace_id, user_id, role) values (${[workspaceId, userId, role].map(literal).join(", ")})`,
  );
}

// Makes the signed-in user of `client` a client of the workspace: the row accept_invitation adds.
// Going through create_invitation would spend the E2E admin's 20 invitations an hour (ADR 0024),
// which the whole suite shares, and the tests of inviting itself need (e2e/invites.spec.ts and
// invite-cap.spec.ts invite through the app; supabase/tests/database pins the RPCs).
export const joinAsClient = (client: BrowserContext, workspaceId: string) => addMember(client, workspaceId, "client");
