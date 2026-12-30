import { defineConfig } from "@playwright/test";
import base from "../../../playwright.config";

// The page weight collector (spec #299 D18): the E2E setup and server, on its own, so it is not
// part of the test run. Chromium only, since check.py counts bytes, which don't depend on the engine.
export default defineConfig({
  ...base,
  testDir: ".",
  testMatch: "collect.spec.ts",
  testIgnore: [],
  globalSetup: "../../../e2e/support/global-setup.ts",
  projects: base.projects?.filter((p) => p.name === "chromium").map((p) => ({ ...p, testIgnore: [] })),
});
