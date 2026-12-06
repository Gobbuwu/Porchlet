import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, type BrowserContext, type Page } from "@playwright/test";
import { upgradeToAal2, withAdminLoginLock } from "./admin-mfa";
import { fillLogin, readSession, secretKey, supabaseEnv } from "./users";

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
    await expect(page).toHaveURL(/\/w$/);
    // The login gave an AAL1 session; owner actions need AAL2 (ADR 0050). See admin-mfa.ts.
    await upgradeToAal2(page.context(), new URL(page.url()).origin);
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

export async function rpc(context: BrowserContext, fn: string, args: Record<string, unknown>) {
  const { url, key } = supabaseEnv();
  const { access_token } = await readSession(context);
  return fetch(`${url}/rest/v1/rpc/${fn}`, {
    method: "POST",
    headers: { apikey: key, authorization: `Bearer ${access_token}`, "content-type": "application/json" },
    body: JSON.stringify(args),
  });
}

// Makes the signed-in user of `client` a client of the workspace: test setup, so it adds the
// membership row with the local stack's secret key, the row accept_invitation adds. Going through
// create_invitation would spend the E2E admin's 20 invitations an hour (ADR 0024), which the whole
// suite shares, and the tests of inviting itself need (e2e/invites.spec.ts and invite-cap.spec.ts
// invite through the app; supabase/tests/database pins the RPCs).
export async function joinAsClient(client: BrowserContext, workspaceId: string) {
  const { url } = supabaseEnv();
  const key = secretKey();
  const { access_token } = await readSession(client);
  const userId = (JSON.parse(Buffer.from(access_token.split(".")[1], "base64url").toString("utf8")) as { sub: string }).sub;
  const res = await fetch(`${url}/rest/v1/workspace_members`, {
    method: "POST",
    headers: { apikey: key, authorization: `Bearer ${key}`, "content-type": "application/json", prefer: "return=minimal" },
    body: JSON.stringify({ workspace_id: workspaceId, user_id: userId, role: "client" }),
  });
  expect(res.status, `add client: ${await res.clone().text()}`).toBe(201);
}
