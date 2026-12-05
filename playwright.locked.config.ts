import { defineConfig } from "@playwright/test";
import base from "./playwright.config";

// Locked tests (ADR 0048, docs/process.md): specs in e2e/locked/ were merged before the code that
// makes them pass. scripts/ci/locked-must-fail.sh runs them with this config on Chromium and
// fails if any test passes. Short timeouts: each is expected to fail on a missing page element.
const chromium = base.projects!.find((p) => p.name === "chromium")!;

export default defineConfig({
  ...base,
  testDir: "./e2e/locked",
  testIgnore: [],
  timeout: 20_000,
  expect: { timeout: 3_000 },
  projects: [{ ...chromium, testIgnore: [] }],
});
