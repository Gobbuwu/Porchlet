import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { startApp, type RunningApp } from "@e2e/support/app-server";
import { FakeManagementApi } from "@e2e/support/fake-management-api";
import { enrolledUser, logInToChallenge, submitCode } from "@e2e/support/mfa";
import { literal, query } from "@e2e/support/pg-wire";
import { expect, randomIp, test, waitForHydration } from "@e2e/support/test";
import { newUser, signUp, signUpAndConfirm } from "@e2e/support/users";
import { createWorkspace, uniqueName } from "@e2e/support/workspaces";
import type { Browser, BrowserContext, Page } from "@playwright/test";

// M5 issue #150, ADR 0056, spec #147 US1-US7, D1, D4, D5, D8, T3 (locked, ADR 0049): the /setup
// wizard, against the app, a fake Management API (e2e/support/fake-management-api.ts) and the
// local stack.
//
// HOW THE APP GETS ITS ENVIRONMENT. These tests start their own `next start` (the E2E run's build)
// on a free port, with SUPABASE_MANAGEMENT_API_URL (the fake, loopback http, D2) and
// SUPABASE_PROJECT_REF set, and read /setup from it; the server Playwright starts is not touched,
// so no config or script has to carry the two variables. /setup must read them at request time
// (a dynamic page, never inlined at build). Sessions are cookies for 127.0.0.1, which the browser
// also sends to the other port, so a login made on the main server counts on the wizard's.
//
// EXCLUSIVE RUN. The wizard changes instance-wide state (the lock, the admin), so this spec runs in
// its own project `chromium-setup`, after `chromium` and before `chromium-cap` (playwright.config.ts),
// and puts the instance row back at the end.
//
// DOM CONTRACT of GET /setup (all asserted below):
//   - <h1> "Set up Porchlet" and three regions (a labelled section, role "region") named exactly
//     "Check", "Configure" and "Claim", each holding one plain <form method=post> to /setup.
//   - Check: field name=token, button "Check access". Configure: name=token, smtp_host, smtp_port,
//     smtp_user, smtp_pass, smtp_admin_email, smtp_sender_name, button "Configure Supabase".
//     Claim: name=token, email, button "Make this account the admin". Every token and smtp_pass
//     input is type=password autocomplete=off and is empty on every page load.
//   - A refusal shows in the region of the posted form as an element with role="alert" and
//     data-refusal="<key>" (the exact key of the spec: token-refused, project-ref-unknown,
//     migrations-pending, rate-limit-key-missing, site-url-invalid, proxy-hops-invalid,
//     smtp-required, setup-incomplete, setup-locked, account-not-found, account-not-confirmed,
//     account-ambiguous, too-many-attempts). Its text may add words; migrations-pending's text
//     names every pending version and the command `supabase db push`.
//   - A success shows in that region as role="status" data-result="ok", plus a list named
//     "Setup report" (role list) whose items carry data-step (token, migrations, server-values,
//     auth-settings, key-hash, admin) and data-state (done | missing). Same inputs, same report.
//   - It works with JavaScript off (plain post, answer after a redirect, ADR 0018) and on.
//   - A successful Claim ends on /login or /w (not /setup, which is locked by then) with a
//     role="status" whose text contains "Setup is complete".
//   - Refusal order, so each case below has one cause: the lock (404) first; then the server values
//     (proxy-hops-invalid, site-url-invalid, rate-limit-key-missing: they need no I/O and the limiter
//     needs them); then rule `setup` (too-many-attempts); project-ref-unknown; smtp-required;
//     token-refused; migrations-pending; and Claim's setup-incomplete (Configure's values not
//     read back from the Management API) before the database's account-* answers.
//   - The 404 after the lock is the app's ordinary not-found, for GET and POST, before any call.
// Not serial mode: a failed test would make Playwright skip the rest, and a locked test must fail itself.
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

function envLocal(): Record<string, string> {
  return Object.fromEntries(
    readFileSync(".env.local", "utf8")
      .split("\n")
      .filter((l) => l.includes("="))
      .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1).trim()]),
  );
}

// The wizard's password_min_length is the local config's minimum_password_length, whatever its value
// (10 until M6 #214, 12 after): the value itself is pinned by e2e/locked/password-length-12.spec.ts.
function configMinPasswordLength(): number {
  const m = /^minimum_password_length = (\d+)$/m.exec(readFileSync("supabase/config.toml", "utf8"));
  if (!m) throw new Error("minimum_password_length not found in supabase/config.toml");
  return Number(m[1]);
}

// Spec #147 D4, field names of the Management API's auth config; texts from supabase/config.toml.
function expectedPatch(): Record<string, unknown> {
  const site = envLocal().SITE_URL;
  const tpl = (n: string) => readFileSync(`supabase/templates/${n}.html`, "utf8");
  return {
    site_url: site,
    uri_allow_list: `${site}/**`,
    password_min_length: configMinPasswordLength(),
    security_update_password_require_current_password: true,
    rate_limit_token_refresh: 150,
    rate_limit_email_sent: 30,
    mailer_autoconfirm: false,
    external_email_enabled: true,
    mfa_totp_enroll_enabled: true,
    mfa_totp_verify_enabled: true,
    mailer_subjects_confirmation: "Confirm your Porchlet account",
    mailer_templates_confirmation_content: tpl("confirmation"),
    mailer_subjects_recovery: "Reset your Porchlet password",
    mailer_templates_recovery_content: tpl("recovery"),
    mailer_subjects_invite: "You're invited to a Porchlet workspace",
    mailer_templates_invite_content: tpl("invite"),
    ...SMTP,
  };
}

// The seven values e2e/locked/setup-auth-values.spec.ts pins (#263) are left out here, so this spec
// passes before and after the wizard sends them; every other field still has to match exactly.
const AUTH_VALUES = [
  "mailer_secure_email_change_enabled",
  "mailer_otp_exp",
  "external_anonymous_users_enabled",
  "security_manual_linking_enabled",
  "jwt_exp",
  "refresh_token_rotation_enabled",
  "security_refresh_token_reuse_interval",
];
const withoutAuthValues = (body: unknown) =>
  Object.fromEntries(Object.entries(body as Record<string, unknown>).filter(([k]) => !AUTH_VALUES.includes(k)));

async function snapshot(): Promise<string> {
  const i = await query("select to_json(i) as j from private.instance i");
  const k = await query("select encode(key_hash, 'hex') as h from private.rate_limit_key");
  return JSON.stringify([i.rows[0].j, k.rows[0]?.h ?? null]);
}

const sha256Hex = (s: string) => createHash("sha256").update(s).digest("hex");

let fake: FakeManagementApi;
let app: RunningApp;
let original: { admin_user_id: string | null; setup_completed_at: string | null };

test.beforeAll(async () => {
  fake = await new FakeManagementApi(TOKEN, REF).start();
  app = await startApp({ SUPABASE_MANAGEMENT_API_URL: fake.url, SUPABASE_PROJECT_REF: REF });
  const row = (await query("select admin_user_id::text as admin_user_id, setup_completed_at::text as setup_completed_at from private.instance")).rows[0];
  original = row as typeof original;
});

test.afterAll(async () => {
  await app?.stop();
  await fake?.stop();
  if (original) {
    await query(
      `update private.instance set admin_user_id = ${literal(original.admin_user_id)}::uuid, setup_completed_at = ${literal(original.setup_completed_at)}::timestamptz`,
    );
  }
  await query(`update private.rate_limit_key set key_hash = decode('${sha256Hex(envLocal().RATE_LIMIT_KEY)}', 'hex')`);
});

test.beforeEach(async () => {
  fake.reset();
  await query("update private.instance set setup_completed_at = null");
});

// --- page helpers ------------------------------------------------------------------------------

async function visitor(browser: Browser, js = true): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ javaScriptEnabled: js, extraHTTPHeaders: { "x-forwarded-for": randomIp() } });
  return { context, page: await context.newPage() };
}

const region = (page: Page, name: "Check" | "Configure" | "Claim") => page.getByRole("region", { name, exact: true });

async function openWizard(page: Page, origin = app.origin) {
  await page.goto(`${origin}/setup`);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Set up Porchlet");
}

async function post(page: Page, name: "Check" | "Configure" | "Claim", fields: Record<string, string>, button: string) {
  const r = region(page, name);
  for (const [field, value] of Object.entries(fields)) await r.locator(`[name="${field}"]`).fill(value);
  await r.getByRole("button", { name: button, exact: true }).click();
  return r;
}

const check = (page: Page, token = TOKEN) => post(page, "Check", { token }, "Check access");
const configure = (page: Page, fields: Record<string, string> = {}, token = TOKEN) =>
  post(page, "Configure", { token, ...SMTP, ...fields }, "Configure Supabase");
const claim = (page: Page, email: string, token = TOKEN) => post(page, "Claim", { token, email }, "Make this account the admin");

async function expectRefusal(r: ReturnType<typeof region>, key: string) {
  await expect(r.locator('[role="alert"]')).toHaveCount(1);
  await expect(r.locator('[role="alert"]')).toHaveAttribute("data-refusal", key);
}

async function expectOk(r: ReturnType<typeof region>) {
  await expect(r.locator('[role="status"]')).toHaveAttribute("data-result", "ok");
}

async function report(page: Page): Promise<string[]> {
  const items = page.getByRole("list", { name: "Setup report" }).getByRole("listitem");
  await expect(items.first()).toBeVisible();
  return items.evaluateAll((els) => els.map((e) => `${e.getAttribute("data-step")}=${e.getAttribute("data-state")}`));
}

const sentChanges = () => [...fake.where("PATCH", "/config/auth"), ...fake.where("POST", "/database/query")];

// --- tests -------------------------------------------------------------------------------------

test("GET /setup asks for a token and does nothing else (US1, D2)", async ({ browser }) => {
  const { context, page } = await visitor(browser);
  await openWizard(page);
  for (const name of ["Check", "Configure", "Claim"] as const) {
    const form = region(page, name).locator("form");
    await expect(form).toHaveCount(1);
    await expect(form).toHaveAttribute("method", /post/i);
    const token = region(page, name).locator('[name="token"]');
    await expect(token).toHaveAttribute("type", "password");
    await expect(token).toHaveAttribute("autocomplete", "off");
    await expect(token).toHaveValue("");
  }
  for (const f of ["smtp_host", "smtp_port", "smtp_user", "smtp_pass", "smtp_admin_email", "smtp_sender_name"]) {
    await expect(region(page, "Configure").locator(`[name="${f}"]`)).toHaveCount(1);
  }
  await expect(region(page, "Configure").locator('[name="smtp_pass"]')).toHaveAttribute("type", "password");
  await expect(region(page, "Claim").locator('[name="email"]')).toHaveCount(1);
  expect(fake.requests, "opening the page calls nobody").toHaveLength(0);
  await context.close();
});

test("a wrong token, or a token for another project, is refused on every form and changes nothing (AC1, US1, T1)", async ({ browser }) => {
  const { context, page } = await visitor(browser);
  await openWizard(page);
  const before = await snapshot();

  await expectRefusal(await check(page, "sbp_wrong"), "token-refused");
  await openWizard(page);
  await expectRefusal(await configure(page, {}, "sbp_wrong"), "token-refused");
  await openWizard(page);
  await expectRefusal(await claim(page, "someone@example.test", "sbp_wrong"), "token-refused");
  expect(fake.requests.length).toBeGreaterThan(0);
  expect(fake.requests.every((r) => !r.authorized), "only the wrong token was sent").toBe(true);

  // The right token, for a project it can't reach.
  fake.reset();
  fake.setForeign(true);
  await openWizard(page);
  await expectRefusal(await check(page), "token-refused");
  await openWizard(page);
  await expectRefusal(await configure(page), "token-refused");

  expect(sentChanges(), "no PATCH and no query").toHaveLength(0);
  expect(await snapshot()).toBe(before);
  await context.close();
});

test("without a project ref the wizard refuses with project-ref-unknown and calls nobody (AC1, D2)", async ({ browser }) => {
  const noRef = await startApp({ SUPABASE_MANAGEMENT_API_URL: fake.url, SUPABASE_PROJECT_REF: undefined });
  try {
    const { context, page } = await visitor(browser);
    await openWizard(page, noRef.origin);
    await expectRefusal(await check(page), "project-ref-unknown");
    await openWizard(page, noRef.origin);
    await expectRefusal(await configure(page), "project-ref-unknown");
    expect(fake.requests).toHaveLength(0);
    await context.close();
  } finally {
    await noRef.stop();
  }
});

test("a pending migration is refused, listing it and naming supabase db push (AC2, US2, D3)", async ({ browser }) => {
  const rows = (await query("select to_json(t) as j from supabase_migrations.schema_migrations t order by version desc limit 2")).rows.map(
    (r) => r.j as { version: string },
  );
  expect(rows).toHaveLength(2);
  const versions = rows.map((r) => r.version);
  const { context, page } = await visitor(browser);
  const before = await snapshot();
  await query(`delete from supabase_migrations.schema_migrations where version in (${versions.map(literal).join(",")})`);
  try {
    await openWizard(page);
    const checked = await check(page);
    await expectRefusal(checked, "migrations-pending");
    for (const v of versions) await expect(checked.locator('[role="alert"]')).toContainText(v);
    await expect(checked.locator('[role="alert"]')).toContainText("supabase db push");
    await openWizard(page);
    const configured = await configure(page);
    await expectRefusal(configured, "migrations-pending");
    await expect(configured.locator('[role="alert"]')).toContainText("supabase db push");
    expect(fake.where("PATCH", "/config/auth"), "no PATCH").toHaveLength(0);
    expect(await snapshot()).toBe(before);
  } finally {
    await query(
      `insert into supabase_migrations.schema_migrations select * from json_populate_recordset(null::supabase_migrations.schema_migrations, ${literal(JSON.stringify(rows))}::json)`,
    );
  }
  await context.close();
});

test("a missing SMTP field is refused with smtp-required, whichever it is (AC3, US3, D4)", async ({ browser }) => {
  const { context, page } = await visitor(browser, false);
  const before = await snapshot();
  for (const field of Object.keys(SMTP)) {
    await openWizard(page);
    await expectRefusal(await configure(page, { [field]: "" }), "smtp-required");
  }
  expect(fake.where("PATCH", "/config/auth"), "no PATCH").toHaveLength(0);
  expect(fake.where("POST", "/database/query"), "no query").toHaveLength(0);
  expect(await snapshot()).toBe(before);
  await context.close();
});

// Server values come from the server's environment: one more app per case (see the header).
const SERVER_VALUE_CASES: { key: string; env: Record<string, string>; name: string }[] = [
  { key: "rate-limit-key-missing", env: { RATE_LIMIT_KEY: "" }, name: "RATE_LIMIT_KEY unset" },
  { key: "rate-limit-key-missing", env: { RATE_LIMIT_KEY: "k".repeat(31) }, name: "RATE_LIMIT_KEY of 31 characters" },
  { key: "site-url-invalid", env: { SITE_URL: "http://example.test" }, name: "SITE_URL http on a public host" },
  { key: "site-url-invalid", env: { SITE_URL: "not a url" }, name: "SITE_URL not a URL" },
  { key: "proxy-hops-invalid", env: { TRUSTED_PROXY_HOPS: "abc" }, name: "TRUSTED_PROXY_HOPS not a number" },
  { key: "proxy-hops-invalid", env: { TRUSTED_PROXY_HOPS: "11" }, name: "TRUSTED_PROXY_HOPS above 10" },
];
for (const c of SERVER_VALUE_CASES) {
  test(`${c.name} is refused with ${c.key}, before anything is sent (AC3, D5)`, async ({ browser }) => {
    const bad = await startApp({ SUPABASE_MANAGEMENT_API_URL: fake.url, SUPABASE_PROJECT_REF: REF, ...c.env });
    try {
      const { context, page } = await visitor(browser, false);
      const before = await snapshot();
      await openWizard(page, bad.origin);
      await expectRefusal(await check(page), c.key);
      await openWizard(page, bad.origin);
      await expectRefusal(await configure(page), c.key);
      expect(fake.where("PATCH", "/config/auth")).toHaveLength(0);
      expect(fake.where("POST", "/database/query")).toHaveLength(0);
      expect(await snapshot()).toBe(before);
      await context.close();
    } finally {
      await bad.stop();
    }
  });
}

// The whole wizard once: Check, an early Claim, Configure twice, bad Claims, the real Claim, then
// the lock. `js` is whether the browser runs JavaScript (AC11 runs it with JavaScript off).
async function runWizard(browser: Browser, js: boolean) {
  const { context, page } = await visitor(browser, js);
  await openWizard(page);
  if (js) await waitForHydration(page);

  // Accounts first (they use the app's own sign-up, so they need the key hash the stack has).
  const admin = await enrolledUser(browser, "setup-admin");
  const pending = newUser("setup-unconfirmed");
  const { context: pendingCtx, page: pendingPage } = await visitor(browser);
  await signUp(pendingPage, pending.email);
  await pendingCtx.close();
  const hashBefore = (await query("select encode(key_hash, 'hex') as h from private.rate_limit_key")).rows[0].h;
  expect(hashBefore).toBe(sha256Hex(envLocal().RATE_LIMIT_KEY));

  // Check: the token, the migrations and the server values are fine; the rest is missing.
  await openWizard(page);
  const checked = await check(page);
  await expectOk(checked);
  const first = await report(page);
  expect(first).toEqual(expect.arrayContaining(["token=done", "migrations=done", "server-values=done", "auth-settings=missing", "admin=missing"]));
  expect(fake.where("PATCH", "/config/auth"), "Check changes nothing").toHaveLength(0);

  // Claim before Configure: the Auth settings aren't D4's yet.
  await openWizard(page);
  await expectRefusal(await claim(page, admin.email), "setup-incomplete");
  const adminRow = async () =>
    (await query("select admin_user_id::text as admin, setup_completed_at is not null as locked from private.instance")).rows[0];
  expect((await adminRow()).locked).toBe(false);

  // Configure: one PATCH equal to D4, the key's hash stored, and the same again the second time.
  await openWizard(page);
  const configured = await configure(page);
  await expectOk(configured);
  const afterOne = await report(page);
  expect(afterOne).toEqual(expect.arrayContaining(["auth-settings=done", "key-hash=done", "admin=missing"]));
  const patches = fake.where("PATCH", `/v1/projects/${REF}/config/auth`);
  expect(patches, "exactly one PATCH").toHaveLength(1);
  expect(patches[0].authorized).toBe(true);
  expect(withoutAuthValues(patches[0].body)).toEqual(expectedPatch());
  const hashAfter = (await query("select encode(key_hash, 'hex') as h from private.rate_limit_key")).rows[0].h;
  expect(hashAfter, "the stored hash is the SHA-256 of the server's key").toBe(sha256Hex(envLocal().RATE_LIMIT_KEY));
  const queries = fake.where("POST", "/database/query");
  expect(JSON.stringify(queries.map((q) => (q.body as { parameters?: unknown }).parameters)), "the hash goes as a parameter").toContain(hashAfter);
  for (const q of queries) {
    const text = (q.body as { query: string }).query;
    for (const secret of [hashAfter, admin.email, TOKEN, SMTP_PASS]) expect(text, "fixed statements, values as parameters").not.toContain(secret);
  }
  const stateOne = await snapshot();

  await openWizard(page);
  await expectOk(await configure(page));
  expect(await report(page), "the same report").toEqual(afterOne);
  expect(fake.where("PATCH", "/config/auth")).toHaveLength(2);
  expect(fake.where("PATCH", "/config/auth")[1].body).toEqual(patches[0].body);
  expect(await snapshot(), "the same state").toBe(stateOne);

  // Sign-in still works with the stored hash.
  const { context: loginCtx, page: loginPage } = await visitor(browser);
  await loginPage.goto("/login");
  await loginPage.getByLabel("Email").fill(admin.email);
  await loginPage.getByLabel("Password", { exact: true }).fill(admin.password);
  await loginPage.getByRole("button", { name: "Log in" }).click();
  await expect(loginPage).toHaveURL((u) => u.pathname === "/mfa" || u.pathname === "/w");
  await loginCtx.close();

  // Claim refusals change nothing.
  const beforeClaim = await snapshot();
  await openWizard(page);
  await expectRefusal(await claim(page, "nobody-here@example.test"), "account-not-found");
  await openWizard(page);
  await expectRefusal(await claim(page, "o'brien'); update private.instance set admin_user_id = null; --@example.test"), "account-not-found");
  await openWizard(page);
  await expectRefusal(await claim(page, pending.email), "account-not-confirmed");
  expect(await snapshot()).toBe(beforeClaim);

  // Capture the forms' hidden fields (the actions' ids), to replay the posts after the lock.
  const hidden: Record<string, Record<string, string>> = {};
  await openWizard(page);
  for (const name of ["Check", "Configure", "Claim"] as const) {
    hidden[name] = await region(page, name).locator('form input[type="hidden"]').evaluateAll((els) =>
      Object.fromEntries(els.map((e) => [(e as HTMLInputElement).name, (e as HTMLInputElement).value])),
    );
  }

  // Claim: the account is the admin and the instance is locked, in one step.
  await openWizard(page);
  await claim(page, admin.email.toUpperCase());
  await expect(page).toHaveURL((u) => u.pathname === "/login" || u.pathname === "/w");
  await expect(page.getByRole("status")).toContainText("Setup is complete");
  const id = (await query(`select id::text as id from auth.users where email = ${literal(admin.email)}`)).rows[0].id;
  const row = await adminRow();
  expect(row).toEqual({ admin: id, locked: true });
  await context.close();
  return { admin, hidden };
}

test("setup end to end: check, configure twice, claim, then 404 for everyone (AC1-AC8, US1-US7)", async ({ browser }) => {
  const { admin, hidden } = await runWizard(browser, true);

  // AC6: the new admin can create a workspace (after the second factor, ADR 0050).
  const { context: adminCtx, page: adminPage } = await visitor(browser);
  await logInToChallenge(adminPage, admin);
  await submitCode(adminPage, admin.factor.next());
  await expect(adminPage).toHaveURL(/\/w(\?.*)?$/);
  await createWorkspace(adminPage, uniqueName("Claimed admin"));

  // AC7: GET and POST answer 404 for no login, a client and the admin, and nobody is called.
  const { context: clientCtx, page: clientPage } = await visitor(browser);
  await signUpAndConfirm(clientPage, "setup-client");
  const { context: anonCtx, page: anonPage } = await visitor(browser);
  const calls = fake.requests.length;
  const values: Record<string, Record<string, string>> = {
    Check: { token: TOKEN },
    Configure: { token: TOKEN, ...SMTP },
    Claim: { token: TOKEN, email: admin.email },
  };
  for (const [kind, ctx, p] of [
    ["no login", anonCtx, anonPage],
    ["a client", clientCtx, clientPage],
    ["the admin", adminCtx, adminPage],
  ] as const) {
    for (const origin of [app.origin, "http://127.0.0.1:3000"]) {
      const res = await p.goto(`${origin}/setup`);
      expect(res!.status(), `${kind}: GET ${origin}/setup`).toBe(404);
      await expect(p.getByRole("heading", { name: "Set up Porchlet" })).toHaveCount(0);
    }
    for (const name of ["Check", "Configure", "Claim"]) {
      const res = await ctx.request.post(`${app.origin}/setup`, {
        form: { ...hidden[name], ...values[name] },
        headers: { origin: app.origin },
        maxRedirects: 0,
      });
      expect(res.status(), `${kind}: POST ${name}`).toBe(404);
    }
  }
  expect(fake.requests.length, "the lock is read before anything is called").toBe(calls);
  await Promise.all([adminCtx.close(), clientCtx.close(), anonCtx.close()]);
});

test("the wizard works with JavaScript off, the whole way (AC11, D1)", async ({ browser }) => {
  const { admin } = await runWizard(browser, false);
  const locked = await query("select setup_completed_at is not null as locked from private.instance");
  expect(locked.rows[0].locked).toBe(true);
  expect(admin.email).toBeTruthy();
});

test("the token and the SMTP password appear in no response, header, cookie, page or log line (AC9, T3)", async ({ browser }) => {
  const leaky = await startApp({ SUPABASE_MANAGEMENT_API_URL: fake.url, SUPABASE_PROJECT_REF: REF });
  try {
    for (const js of [true, false]) {
      fake.reset();
      await query("update private.instance set setup_completed_at = null");
      const { context, page } = await visitor(browser, js);
      const seen: string[] = [];
      page.on("request", (r) => seen.push(`${r.method()} ${r.url()}`));
      page.on("response", async (res) => {
        const headers = JSON.stringify(await res.allHeaders().catch(() => ({})));
        const body = await res.text().catch(() => "");
        seen.push(`${res.status()} ${res.url()} ${headers} ${body}`);
      });
      await openWizard(page, leaky.origin);
      await check(page, "sbp_wrong"); // a failed call: its log line has the status only
      await openWizard(page, leaky.origin);
      await expectOk(await check(page));
      await openWizard(page, leaky.origin);
      await expectOk(await configure(page));
      await openWizard(page, leaky.origin);
      await claim(page, "nobody-here@example.test");
      await page.waitForLoadState("networkidle");
      const inputs = await page.locator("input").evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value));
      const everything = JSON.stringify([seen, await context.cookies(), await page.content(), inputs, leaky.output()]);
      for (const secret of [TOKEN, SMTP_PASS, "sbp_wrong"]) expect(everything, `js=${js}: ${secret.slice(0, 8)}...`).not.toContain(secret);
      expect(seen.length).toBeGreaterThan(0);
      await context.close();
    }
  } finally {
    await leaky.stop();
  }
});

test("the 11th post in 10 minutes from one address answers too-many-attempts, before any call (AC10, D8)", async ({ browser }) => {
  const { context, page } = await visitor(browser, false);
  for (let i = 1; i <= 10; i++) {
    await openWizard(page);
    await expectRefusal(await check(page, `sbp_wrong_${i}`), "token-refused");
  }
  const calls = fake.requests.length;
  expect(calls).toBe(10);
  await openWizard(page);
  await expectRefusal(await check(page, "sbp_wrong_11"), "too-many-attempts");
  expect(fake.requests.length, "the 11th never reached Supabase").toBe(calls);
  // Another visitor address has its own bucket.
  const { context: other, page: otherPage } = await visitor(browser, false);
  await openWizard(otherPage);
  await expectRefusal(await check(otherPage, "sbp_wrong_12"), "token-refused");
  await Promise.all([context.close(), other.close()]);
});
