import { defineConfig, devices } from "@playwright/test";

// Only for scripts/siegekit/run.sh: records the HAR and sessions SiegeKit's access-control
// checks need. Not part of the E2E suite (its testDir is ./e2e). The app must already run on
// 127.0.0.1:3000 against the local stack. PW_CHROMIUM_PATH as in the main config.
const chromiumPath = process.env.PW_CHROMIUM_PATH;

export default defineConfig({
  testDir: ".",
  testMatch: /record\.spec\.ts/,
  // The E2E admin has a TOTP factor since M4 (#109): the recorders log in through /mfa with it.
  globalSetup: "../../e2e/support/global-setup.ts",
  retries: 0,
  reporter: "line",
  use: {
    ...devices["Desktop Chrome"],
    baseURL: "http://127.0.0.1:3000",
    actionTimeout: 15_000,
    trace: "off",
    ...(chromiumPath ? { launchOptions: { executablePath: chromiumPath } } : {}),
  },
});
