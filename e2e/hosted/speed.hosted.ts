import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { openProject, upload } from "../support/files";
import { HAS_ACCOUNT } from "../support/invites";
import { png } from "../support/png";
import { openSection } from "../support/workspace-pages";
import { createProject, createWorkspace, uniqueName } from "../support/workspaces";
import { creds, enrol, expectNotice, inviteLinkPath, logIn, removeAuthenticator } from "./support";

// Speed record, spec #299 T5 and V4: LCP, CLS and INP on a phone profile with the largest image
// a client can be sent. Lab numbers (one machine, throttled Chromium), not field data. It prints a
// table and fails nothing: the record in docs/milestones/M7.md is the proof.

// Lighthouse's mobile throttling (150 ms, 1.6 Mbps down, 750 Kbps up, 4x CPU), and a quicker link
// to show how much of a large image's time is the link.
const PROFILES = [
  { name: "slow 4G, 4x CPU", latency: 150, down: 1_600_000, up: 750_000, cpu: 4 },
  { name: "fast 4G, 4x CPU", latency: 60, down: 9_000_000, up: 1_500_000, cpu: 4 },
];
const PHONE = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true };
const RUNS = 3;

const OBSERVE = `
  window.__vitals = { lcp: 0, cls: 0, inp: 0 };
  new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__vitals.lcp = e.startTime; })
    .observe({ type: "largest-contentful-paint", buffered: true });
  new PerformanceObserver((l) => { for (const e of l.getEntries()) if (!e.hadRecentInput) window.__vitals.cls += e.value; })
    .observe({ type: "layout-shift", buffered: true });
  new PerformanceObserver((l) => { for (const e of l.getEntries()) if (e.interactionId) window.__vitals.inp = Math.max(window.__vitals.inp, e.duration); })
    .observe({ type: "event", durationThreshold: 16, buffered: true });
`;

// work: when the last of the page's uploaded pictures had arrived. LCP can't show it: the scene
// behind the frame is larger than the file, so LCP is reported for the scene.
type Vitals = { lcp: number; cls: number; inp: number; work: number };
type State = Awaited<ReturnType<BrowserContext["storageState"]>>;

async function measure(
  browser: Browser,
  state: State,
  path: string,
  profile: (typeof PROFILES)[number],
  act: (page: Page) => Promise<unknown>,
): Promise<Vitals> {
  const context = await browser.newContext({ ...PHONE, storageState: state });
  await context.addInitScript(OBSERVE);
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send("Network.enable");
  await cdp.send("Network.emulateNetworkConditions", {
    offline: false,
    latency: profile.latency,
    downloadThroughput: profile.down / 8,
    uploadThroughput: profile.up / 8,
  });
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: profile.cpu });
  await page.goto(path, { waitUntil: "load", timeout: 120_000 });
  await page.waitForLoadState("networkidle", { timeout: 120_000 });
  const loaded = await page.evaluate(() => ({ ...(window as never as { __vitals: Vitals }).__vitals }));
  const work = await page.evaluate(() =>
    Math.max(0, ...performance.getEntriesByType("resource").filter((r) => r.name.includes("/files/")).map((r) => (r as PerformanceResourceTiming).responseEnd)),
  );
  await act(page);
  await page.waitForTimeout(1000);
  const after = await page.evaluate(() => (window as never as { __vitals: Vitals }).__vitals.inp);
  await context.close();
  return { lcp: loaded.lcp, cls: loaded.cls, inp: after, work };
}

const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];

test("speed on a phone profile with a 4 MiB image", async ({ browser, browserName }) => {
  test.skip(browserName !== "chromium", "LCP, INP and CLS are read from Chromium");
  test.setTimeout(900_000);
  const all = creds();
  const admin = await (await browser.newContext()).newPage();
  const client = await (await browser.newContext()).newPage();
  await logIn(admin, all.admin);
  const factor = await enrol(admin, "Speed record", all.admin.password, true);
  const wid = await createWorkspace(admin, uniqueName("Speed"));
  await createProject(admin, "Speed");
  const project = await openProject(admin, wid, "Speed");
  // 1180 x 1180 of noise: just under the 4 MiB limit, and it does not compress on the way.
  const image = png(1180, 1180, { noise: true });
  await upload(admin, "work.png", "image/png", image);
  await expectNotice(admin, "File uploaded.");
  await admin.goto(`/w/${wid}`);
  await openSection(admin, "People");
  await admin.getByLabel("Client's email").fill(all.browsers.chromium.client.email);
  await admin.getByRole("button", { name: "Send invitation" }).click();
  await expectNotice(admin, HAS_ACCOUNT);
  const link = await inviteLinkPath(admin);
  await logIn(client, all.browsers.chromium.client);
  await client.goto(link);
  await client.getByRole("button", { name: "Join workspace" }).click();
  await expect(client).toHaveURL(new RegExp("notice=joined-workspace$"));

  const nobody = await (await browser.newContext()).storageState();
  const visits = [
    { page: "/", state: nobody, path: "/", act: async () => {} },
    { page: "/login", state: nobody, path: "/login", act: async (p: Page) => p.getByLabel("Email").tap() },
    { page: "client review", state: await client.context().storageState(), path: project, act: async (p: Page) => p.getByRole("button", { name: "Request changes" }).first().tap() },
    { page: "owner projects", state: await admin.context().storageState(), path: `/w/${wid}`, act: async (p: Page) => p.getByText("Edit project").first().tap() },
  ];
  const rows = ["| Page | Profile | LCP s | CLS | INP ms | Uploaded picture shown s |", "|---|---|---|---|---|---|"];
  for (const profile of PROFILES) {
    for (const visit of visits) {
      const runs: Vitals[] = [];
      for (let i = 0; i < RUNS; i++) runs.push(await measure(browser, visit.state, visit.path, profile, visit.act));
      const of = (key: keyof Vitals) => median(runs.map((r) => r[key]));
      rows.push(`| ${visit.page} | ${profile.name} | ${(of("lcp") / 1000).toFixed(2)} | ${of("cls").toFixed(3)} | ${of("inp") || "under 16"} | ${of("work") ? (of("work") / 1000).toFixed(1) : "none"} |`);
      console.log(rows.at(-1));
    }
  }
  console.log(`image: ${image.length} bytes, median of ${RUNS} cold loads\n${rows.join("\n")}`);
  await removeAuthenticator(admin, "Speed record", factor);
});
