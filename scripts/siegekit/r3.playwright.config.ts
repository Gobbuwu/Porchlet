import { defineConfig } from "@playwright/test";
import base from "./playwright.config";

// Only for scripts/siegekit/r3-run.sh: the same setup as R2's recorder, running R3's.
export default defineConfig({ ...base, testMatch: /r3-record\.spec\.ts/ });
