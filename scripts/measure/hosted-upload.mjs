// M3 issue #65: upload and download timings on a hosted deployment (docs/milestones/M3.md). Run with
//   M3_BASE=https://<preview> M3_EMAIL=... M3_PASSWORD=... M3_WORKSPACE=<uuid> \
//   node scripts/measure/hosted-upload.mjs
// Optional: M3_BYPASS (a Vercel "Protection Bypass for Automation" secret, sent as a header so a
// protected preview opens; keep it in the environment, never in a file), PW_CHROMIUM_PATH (a
// Chromium or Chrome binary) or M3_CHANNEL=chrome (use the installed Google Chrome).
// against a throwaway project only (porchlet-test). Signs in as the owner, uploads each size to the
// workspace's "M3 project", downloads it back, and prints one JSON line per step: sizes, wall-clock
// milliseconds, and whether the downloaded bytes hash the same as the uploaded ones.
import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { chromium } from "playwright";

const { M3_BASE, M3_EMAIL, M3_PASSWORD, M3_WORKSPACE } = process.env;
if (!M3_BASE || !M3_EMAIL || !M3_PASSWORD || !M3_WORKSPACE) throw new Error("set M3_BASE, M3_EMAIL, M3_PASSWORD, M3_WORKSPACE");
const MiB = 1024 * 1024;
const SIZES = (process.env.M3_SIZES ?? `${MiB},${3 * MiB},${4 * MiB},${4 * MiB + 1}`).split(",").map(Number);
const REPEATS = Number(process.env.M3_REPEATS ?? 3);
const RUN = new Date().toISOString().replace(/\D/g, "").slice(4, 14); // unique names per run
const out = (o) => console.log(JSON.stringify(o));
const sha = (b) => createHash("sha256").update(b).digest("hex");

const launch = process.env.PW_CHROMIUM_PATH
  ? { executablePath: process.env.PW_CHROMIUM_PATH }
  : process.env.M3_CHANNEL
    ? { channel: process.env.M3_CHANNEL }
    : {};
const browser = await chromium.launch(launch);
const extraHTTPHeaders = process.env.M3_BYPASS
  ? { "x-vercel-protection-bypass": process.env.M3_BYPASS, "x-vercel-set-bypass-cookie": "true" }
  : undefined;
const page = await (await browser.newContext({ baseURL: M3_BASE, extraHTTPHeaders })).newPage();
await page.goto("/login");
await page.getByLabel("Email").fill(M3_EMAIL);
await page.getByLabel("Password", { exact: true }).fill(M3_PASSWORD);
await page.getByRole("button", { name: /log in|sign in/i }).click();
await page.waitForURL((u) => !u.pathname.startsWith("/login"), { timeout: 30000 });
await page.goto(`/w/${M3_WORKSPACE}`);
await page.getByRole("link", { name: "M3 project", exact: true }).click();
await page.waitForURL(/\/p\//);
const project = page.url();
out({ step: "signed-in", base: M3_BASE, at: new Date().toISOString() });

for (const size of SIZES) {
  for (let i = 1; i <= REPEATS; i++) {
    const bytes = randomBytes(size);
    const name = `m3-${RUN}-${size}-${i}.pdf`;
    await page.goto(project);
    await page.getByLabel("File", { exact: true }).setInputFiles({ name, mimeType: "application/pdf", buffer: bytes });
    const t0 = Date.now();
    await page.getByRole("button", { name: "Upload file" }).click();
    // The form's own message paragraphs only: Next's route announcer is an empty role=alert too.
    const status = page.locator('p[role="status"], p[role="alert"]');
    await status.first().waitFor({ timeout: 120000 });
    const upMs = Date.now() - t0;
    const answer = (await status.first().innerText()).trim();
    if (answer === "") throw new Error(`empty answer for size ${size}; the measurement is not valid`);
    const row = { step: "upload", size, run: i, ms: upMs, answer };
    if (answer === "File uploaded.") {
      await page.goto(project);
      const link = page.getByRole("list", { name: "Files" }).getByRole("listitem", { name, exact: true }).getByRole("link", { name: "Download" });
      const t1 = Date.now();
      const [file] = await Promise.all([page.waitForEvent("download", { timeout: 120000 }), link.click()]);
      const path = await file.path();
      row.downloadMs = Date.now() - t1;
      row.downloadedBytes = readFileSync(path).length;
      row.identical = sha(readFileSync(path)) === sha(bytes);
    }
    out(row);
  }
}
await browser.close();
