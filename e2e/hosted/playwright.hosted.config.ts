import { defineConfig, devices } from "@playwright/test";
import { bypassHeaders, hostedUrl } from "./support";

// The hosted feature check (ticket #207, e2e/hosted/README.md): runs against a deployed instance,
// never in CI. The specs are *.hosted.ts so that playwright.config.ts, which collects *.spec.ts and
// *.test.ts under e2e/, never picks them up.
//   HOSTED_URL         the deployment's origin (https://...; http only on loopback)
//   HOSTED_CREDS       path of creds.json, outside the repository (read by the specs)
//   HOSTED_CHANNEL     optional: an installed browser for the chromium project, e.g. chrome, msedge
//   HOSTED_EXECUTABLE  optional: path of a Chromium executable for the chromium project
//   HOSTED_BYPASS      optional: Vercel's "Protection Bypass for Automation" secret
//   HOSTED_IGNORE_TLS  optional: 1 skips certificate checks in webkit (M5.md #156, Windows)
const channel = process.env.HOSTED_CHANNEL;
const executablePath = process.env.HOSTED_EXECUTABLE;

// Browsers started without a UTF-8 locale name a non-ASCII download "download" (measured: headless
// Chromium on Linux with LANG unset).
if (!process.env.LANG && !process.env.LC_ALL) process.env.LANG = "C.UTF-8";

export default defineConfig({
  testDir: ".",
  testMatch: "*.hosted.ts",
  outputDir: "../../test-results/hosted",
  // One worker: the three browsers share one instance admin and one visitor IP's rate limits.
  workers: 1,
  fullyParallel: false,
  retries: 0,
  forbidOnly: true,
  timeout: 180_000,
  expect: { timeout: 20_000 },
  reporter: "list",
  // No traces, screenshots or video: they would hold the accounts' passwords.
  use: {
    baseURL: hostedUrl(),
    extraHTTPHeaders: bypassHeaders(),
    actionTimeout: 30_000,
    trace: "off",
    screenshot: "off",
    video: "off",
  },
  projects: [
    {
      name: "chromium",
      use: {
        ...devices["Desktop Chrome"],
        ...(channel ? { channel } : {}),
        ...(executablePath ? { launchOptions: { executablePath } } : {}),
      },
    },
    {
      name: "firefox",
      // Form history off, as in playwright.config.ts (M1.md).
      use: { ...devices["Desktop Firefox"], launchOptions: { firefoxUserPrefs: { "browser.formfill.enable": false } } },
    },
    {
      name: "webkit",
      use: { ...devices["Desktop Safari"], ignoreHTTPSErrors: process.env.HOSTED_IGNORE_TLS === "1" },
    },
  ],
});
