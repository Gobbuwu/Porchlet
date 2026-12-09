import { randomBytes } from "node:crypto";
import { startApp, type RunningApp } from "@e2e/support/app-server";
import { FakeManagementApi } from "@e2e/support/fake-management-api";
import { literal, query } from "@e2e/support/pg-wire";
import { expect, randomIp, test } from "@e2e/support/test";
import { newUser } from "@e2e/support/users";
import type { Browser, BrowserContext, Page } from "@playwright/test";

// M5 issue #190 (wizard usability fixes from the #157 hosted run), ADR 0056, spec #147 (locked, ADR
// 0049). AC4 (the operations docs) is docs only and has no test. The DOM contract of /setup is the
// one in e2e/setup-wizard.spec.ts; this spec adds:
//   AC1  after Configure's PATCH the report does not list auth-settings as missing because the
//        first read of the config was stale (the fake answers the pre-PATCH config once). Either a
//        short bounded re-read or trusting the PATCH answer passes.
//   AC2  a 401 or 403 from the Management API, after the token was accepted for the project, is
//        refused with the key `token-permission` (text names the permission), on the page of the form
//        that was posted; the server log has one line with the status and the API's error code, and
//        no line holds the token. (A wrong token, or a project it can't reach, stays `token-refused`:
//        e2e/setup-wizard.spec.ts.)
//   AC3  sign-up on an instance whose setup is not complete, and whose rate-limit key is not stored
//        yet, shows a message that points to /setup, not "Something went wrong".
//   AC5  "rate limit unavailable: key refused" is logged once per process, not on every request.
// The apps here start with a RATE_LIMIT_KEY the database has no hash for ("key refused", as on a
// fresh instance), so the stack's own key and the other specs are untouched. Instance-wide state (the
// lock) changes, so the spec runs in its own project `chromium-setup-usability`, after
// `chromium-setup` (playwright.config.ts), and puts the instance row back at the end.
// Unverified against the real API: the shape of its refusal bodies (the fake sends {message, code}).
test.describe.configure({ timeout: 180_000 });

const TOKEN = `sbp_${randomBytes(20).toString("hex")}`;
const REF = "abcdefghijklmnopqrst";
const SMTP_PASS = `smtp-${randomBytes(12).toString("hex")}`;
const SMTP = {
  smtp_host: "smtp.example.test",
  smtp_port: "587",
  smtp_user: "porchlet-mailer",
  smtp_pass: SMTP_PASS,
  smtp_admin_email: "no-reply@example.test",
  smtp_sender_name: "Porchlet",
};
const UNSTORED_KEY = "u".repeat(48);
const REFUSED_KEY_LINE = "rate limit unavailable: key refused";
const API_CODE = "insufficient_privileges";

let fake: FakeManagementApi;
let app: RunningApp;
let original: { admin_user_id: string | null; setup_completed_at: string | null };
let storedKeyHash: string | null;

// A successful Configure stores this app's key hash; put the stack's own back so later tests (and
// later specs) see the key as it was (same pattern as e2e/setup-wizard.spec.ts).
async function restoreKeyHash() {
  await query(
    storedKeyHash === null
      ? "delete from private.rate_limit_key"
      : `update private.rate_limit_key set key_hash = decode(${literal(storedKeyHash)}, 'hex')`,
  );
}

test.beforeAll(async () => {
  fake = await new FakeManagementApi(TOKEN, REF).start();
  // The stack's key is the stored one; this app's differs, so its limiter has no stored hash to match.
  app = await startApp({ SUPABASE_MANAGEMENT_API_URL: fake.url, SUPABASE_PROJECT_REF: REF, RATE_LIMIT_KEY: UNSTORED_KEY });
  original = (
    await query("select admin_user_id::text as admin_user_id, setup_completed_at::text as setup_completed_at from private.instance")
  ).rows[0] as typeof original;
  storedKeyHash = ((await query("select encode(key_hash, 'hex') as h from private.rate_limit_key")).rows[0]?.h as string | undefined) ?? null;
});

test.afterAll(async () => {
  await app?.stop();
  await fake?.stop();
  if (original) {
    await query(
      `update private.instance set admin_user_id = ${literal(original.admin_user_id)}::uuid, setup_completed_at = ${literal(original.setup_completed_at)}::timestamptz`,
    );
  }
  if (storedKeyHash !== undefined) await restoreKeyHash();
});

test.beforeEach(async () => {
  fake.reset();
  await restoreKeyHash();
  await query("update private.instance set setup_completed_at = null");
});

test.afterEach(async () => {
  await restoreKeyHash();
});

async function visitor(browser: Browser): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ javaScriptEnabled: false, extraHTTPHeaders: { "x-forwarded-for": randomIp() } });
  return { context, page: await context.newPage() };
}

const region = (page: Page, name: "Check" | "Configure" | "Claim") => page.getByRole("region", { name, exact: true });

async function openWizard(page: Page, origin = app.origin) {
  await page.goto(`${origin}/setup`);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Set up Porchlet");
}

async function post(page: Page, name: "Check" | "Configure", fields: Record<string, string>, button: string) {
  const r = region(page, name);
  for (const [field, value] of Object.entries(fields)) await r.locator(`[name="${field}"]`).fill(value);
  await r.getByRole("button", { name: button, exact: true }).click();
  return r;
}

const check = (page: Page) => post(page, "Check", { token: TOKEN }, "Check access");
const configure = (page: Page) => post(page, "Configure", { token: TOKEN, ...SMTP }, "Configure Supabase");

async function expectRefusal(r: ReturnType<typeof region>, key: string) {
  await expect(r.locator('[role="alert"]')).toHaveCount(1);
  await expect(r.locator('[role="alert"]')).toHaveAttribute("data-refusal", key);
}

async function report(page: Page): Promise<string[]> {
  const items = page.getByRole("list", { name: "Setup report" }).getByRole("listitem");
  await expect(items.first()).toBeVisible();
  return items.evaluateAll((els) => els.map((e) => `${e.getAttribute("data-step")}=${e.getAttribute("data-state")}`));
}

const denial = { message: "Your account does not have the necessary privileges to access this endpoint.", code: API_CODE };

// --- AC1 ----------------------------------------------------------------------------------------

test("Configure's report does not call auth-settings missing when the first read is stale (AC1)", async ({ browser }) => {
  const { context, page } = await visitor(browser);
  fake.setStaleReads(1);
  await openWizard(page);
  const r = await configure(page);
  await expect(r.locator('[role="status"]')).toHaveAttribute("data-result", "ok");
  expect(fake.where("PATCH", "/config/auth"), "one PATCH").toHaveLength(1);
  expect(await report(page)).toEqual(expect.arrayContaining(["auth-settings=done", "key-hash=done"]));
  await context.close();
});

// --- AC2 ----------------------------------------------------------------------------------------

test("a 403 on the auth config update is refused with token-permission, naming the cause (AC2)", async ({ browser }) => {
  const { context, page } = await visitor(browser);
  fake.deny("PATCH", "/config/auth", 403, denial);
  await openWizard(page);
  const r = await configure(page);
  await expectRefusal(r, "token-permission");
  await expect(r.locator('[role="alert"]')).toContainText(/permission/i);
  await expect(r.locator('[role="alert"]')).not.toContainText("Something went wrong");
  expect(fake.storedConfig, "nothing was changed").not.toHaveProperty("smtp_host");
  expect(fake.where("POST", "/database/query").filter((q) => JSON.stringify(q.body).includes("setup_store_key_hash"))).toHaveLength(0);
  await context.close();
});

test("a 401 on the auth config update is refused with token-permission too (AC2)", async ({ browser }) => {
  const { context, page } = await visitor(browser);
  fake.deny("PATCH", "/config/auth", 401, denial);
  await openWizard(page);
  await expectRefusal(await configure(page), "token-permission");
  await context.close();
});

test("a 403 on the database query is refused with token-permission, on Check as on Configure (AC2)", async ({ browser }) => {
  const { context, page } = await visitor(browser);
  fake.deny("POST", "/database/query", 403, denial);
  await openWizard(page);
  const checked = await check(page);
  await expectRefusal(checked, "token-permission");
  await expect(checked.locator('[role="alert"]')).toContainText(/permission/i);
  await openWizard(page);
  await expectRefusal(await configure(page), "token-permission");
  expect(fake.where("PATCH", "/config/auth"), "no PATCH after the refused read").toHaveLength(0);
  await context.close();
});

test("a refusal is logged with its status and the API's error code, never the token (AC2)", async ({ browser }) => {
  const { context, page } = await visitor(browser);
  fake.deny("PATCH", "/config/auth", 403, denial);
  const before = app.output().length; // earlier tests' lines carry the same code
  await openWizard(page);
  await expectRefusal(await configure(page), "token-permission");
  const lines = app.output().slice(before).split("\n");
  const logged = lines.filter((l) => l.includes(API_CODE));
  expect(logged, "one line names the API's error code").toHaveLength(1);
  expect(logged[0], "the same line has the status").toContain("403");
  const all = app.output();
  for (const secret of [TOKEN, SMTP_PASS]) expect(all, "no secret in the log").not.toContain(secret);
  expect(all, "not the API's message either").not.toContain(denial.message);
  await context.close();
});

// --- AC3 ----------------------------------------------------------------------------------------

async function signUpOn(page: Page, origin: string) {
  await page.goto(`${origin}/signup`);
  await page.getByLabel("Email").fill(newUser("usability").email);
  await page.getByRole("button", { name: "Create account" }).click();
}

test("sign-up before setup is complete points the operator to /setup (AC3)", async ({ browser }) => {
  const { context, page } = await visitor(browser);
  await signUpOn(page, app.origin);
  const alert = page.locator('main [role="alert"]');
  await expect(alert).toContainText("/setup");
  await expect(alert).not.toContainText("Something went wrong");
  await context.close();
});

// --- AC5 ----------------------------------------------------------------------------------------

test("the key-refused warning is logged once per process (AC5)", async ({ browser }) => {
  const own = await startApp({ RATE_LIMIT_KEY: UNSTORED_KEY });
  try {
    const { context, page } = await visitor(browser);
    for (let i = 0; i < 4; i++) {
      await signUpOn(page, own.origin);
      await expect(page.locator('main [role="alert"]')).toBeVisible();
    }
    const count = own.output().split("\n").filter((l) => l.includes(REFUSED_KEY_LINE)).length;
    expect(count, `four requests that hit the limiter, ${REFUSED_KEY_LINE} lines`).toBe(1);
    await context.close();
  } finally {
    await own.stop();
  }
});
