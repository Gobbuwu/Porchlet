import { defineConfig, devices } from "@playwright/test";

// E2E runs against the production build (`next start`) and the local Supabase stack
// (`npx supabase start`, then scripts/e2e/write-env.sh for .env.local). PW_CHROMIUM_PATH lets a machine with a preinstalled Chromium use it instead
// of Playwright's download; CI leaves it unset.
const chromiumPath = process.env.PW_CHROMIUM_PATH;

export default defineConfig({
  testDir: "./e2e",
  // Enrols the E2E admin's TOTP factor once per run (ADR 0050).
  globalSetup: "./e2e/support/global-setup.ts",
  // Locked tests (ADR 0049) run only under playwright.locked.config.ts, where each must fail.
  testIgnore: "**/locked/**",
  forbidOnly: !!process.env.CI,
  retries: 0,
  reporter: process.env.CI ? [["list"], ["github"]] : "list",
  use: { baseURL: "http://127.0.0.1:3000", trace: "off" },
  projects: [
    {
      name: "chromium",
      use: {
        ...devices["Desktop Chrome"],
        ...(chromiumPath ? { launchOptions: { executablePath: chromiumPath } } : {}),
      },
    },
    {
      name: "firefox",
      use: {
        ...devices["Desktop Firefox"],
        // Form history off: in Playwright's headless Firefox, once an email is saved (typed and
        // sent earlier in the same test), a click on the submit button sometimes loses its mouse
        // press and the form is never sent. Measured: 20 of 450 clicks lost with the default, 0 of
        // 450 with this pref; visible Firefox and Mozilla's own Firefox lost none (M1.md). A bug in
        // Playwright's headless Firefox, not reported upstream: on each Playwright bump, re-run the
        // same-email tests without this pref and drop it once they pass.
        launchOptions: { firefoxUserPrefs: { "browser.formfill.enable": false } },
      },
    },
    { name: "webkit", use: { ...devices["Desktop Safari"] } },
  ].flatMap((project) => [
    // e2e/invite-cap.spec.ts uses up the E2E admin's 20 invitations per hour, which the other
    // tests need, so it runs on its own after them: `--project=chromium --project=chromium-cap`
    // (ADR 0024). Run scripts/e2e/make-admin.sh again for a fresh admin before the next run.
    // e2e/store-failure.spec.ts takes a type off the bucket's list for a moment, so it runs there
    // too (issue #61). e2e/setup-locked-log.spec.ts locks setup for a moment, which the setup tests
    // can't have (issue #270).
    // e2e/setup-wizard.spec.ts (M5 #150) locks the instance and swaps its admin for a while, so it
    // runs alone: on Chromium only (plain forms; the engine doesn't matter), after `chromium` and
    // before `chromium-cap`, which therefore pulls it in with `--project=chromium-cap`.
    // e2e/instant.spec.ts times the app's own speed (100 ms from a click to the next heading), which
    // another worker on the same runner can push past: WebKit in CI took 125 ms beside one. So it
    // runs alone, after the main project; what follows depends on it, never running beside it.
    // e2e/login-wait.spec.ts too (400 ms from "Log in" to the lit button, issue #352).
    { ...project, testIgnore: [/(invite-cap|store-failure|setup-locked-log|setup-wizard|setup-usability|instant|login-wait)\.spec\.ts/, "**/locked/**"] },
    {
      ...project,
      name: `${project.name}-timing`,
      testMatch: /(instant|login-wait)\.spec\.ts/,
      testIgnore: "**/locked/**",
      dependencies: [project.name],
    },
    {
      ...project,
      name: `${project.name}-cap`,
      testMatch: /(invite-cap|store-failure|setup-locked-log)\.spec\.ts/,
      testIgnore: "**/locked/**",
      dependencies:
        project.name === "chromium" ? ["chromium-setup", "chromium-setup-usability"] : [`${project.name}-timing`],
    },
  ]).concat([
    {
      use: {
        ...devices["Desktop Chrome"],
        ...(chromiumPath ? { launchOptions: { executablePath: chromiumPath } } : {}),
      },
      name: "chromium-setup",
      testMatch: /setup-wizard\.spec\.ts/,
      testIgnore: "**/locked/**",
      dependencies: ["chromium-timing"],
    },
    // M5 #190: also changes instance-wide state (the lock, the rate-limit key's use), so it runs
    // after chromium-setup, never beside it.
    {
      use: {
        ...devices["Desktop Chrome"],
        ...(chromiumPath ? { launchOptions: { executablePath: chromiumPath } } : {}),
      },
      name: "chromium-setup-usability",
      testMatch: /setup-usability\.spec\.ts/,
      testIgnore: "**/locked/**",
      dependencies: ["chromium-setup"],
    },
  ]),
  webServer: {
    command: "npm run start -- --hostname 127.0.0.1 --port 3000",
    url: "http://127.0.0.1:3000/api/health",
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
  },
});
