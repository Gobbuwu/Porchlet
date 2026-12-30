import type { Browser, BrowserContext, Page } from "@playwright/test";
import axe from "axe-core";
import { openProject, upload } from "@e2e/support/files";
import { enrolledUser, logInToChallenge } from "@e2e/support/mfa";
import { expect, randomIp, test } from "@e2e/support/test";
import { signUpAndConfirm } from "@e2e/support/users";
import { createProject, createWorkspace, joinAsClient, logInAsAdmin, uniqueName } from "@e2e/support/workspaces";

// The Porch light look on every page (spec #299 D2 to D5, D16, D19, D20; ticket #301). Each test
// reports every page that breaks its rule, not just the first.

const PAGE_BG = "rgb(7, 6, 5)";
const RING = "rgb(125, 180, 255)";
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
// No space to wrap at: the case that makes a narrow page scroll sideways.
const LONG_NAME = `${"wide".repeat(25)}.png`;

type State = Awaited<ReturnType<BrowserContext["storageState"]>>;
type Visit = { label: string; url: string; state?: State };

let visitors: Visit[] = [];
let members: Visit[] = [];
let names: string[] = [];
let clientProject: Visit;

async function signedIn(browser: Browser, logIn: (page: Page) => Promise<unknown>): Promise<State> {
  const context = await browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": randomIp() } });
  await logIn(await context.newPage());
  const state = await context.storageState();
  await context.close();
  return state;
}

test.beforeAll(async ({ browser }) => {
  test.setTimeout(120_000);
  let wid = "";
  let project = "";
  const workspaceName = uniqueName("Look");
  const projectName = uniqueName("Project");
  names = [workspaceName, projectName];
  const owner = await signedIn(browser, async (page) => {
    await logInAsAdmin(page);
    wid = await createWorkspace(page, workspaceName);
    await createProject(page, projectName);
    project = await openProject(page, wid, projectName);
    await upload(page, LONG_NAME, "image/png", PNG);
    await expect(page.getByRole("status")).toHaveText("File uploaded.");
  });
  const client = await signedIn(browser, async (page) => {
    await signUpAndConfirm(page, "look-client");
    await joinAsClient(page.context(), wid);
  });
  const user = await enrolledUser(browser, "look-mfa");
  const challenged = await signedIn(browser, (page) => logInToChallenge(page, user));

  const token = "0".repeat(64);
  visitors = ["/", "/login", "/signup", "/forgot", "/setup", `/auth/confirm?type=email&token_hash=${token}`, "/no-such-page"].map(
    (url) => ({ label: url.split("?")[0], url }),
  );
  clientProject = { label: "client project", url: project, state: client };
  members = [
    { label: "/mfa", url: "/mfa", state: challenged },
    { label: "/reset", url: "/reset", state: client },
    { label: "/invite", url: `/invite?token=${token}`, state: client },
    { label: "/settings", url: "/settings", state: client },
    { label: "/w", url: "/w", state: owner },
    { label: "owner workspace", url: `/w/${wid}`, state: owner },
    { label: "client workspace", url: `/w/${wid}`, state: client },
    { label: "owner project", url: project, state: owner },
    clientProject,
  ];
});

// Runs `check` on each page in a context of its own, and returns every problem it reported.
async function problemsOn(
  browser: Browser,
  visits: Visit[],
  check: (page: Page) => Promise<string[]>,
  options: Parameters<Browser["newContext"]>[0] = {},
): Promise<string[]> {
  const problems: string[] = [];
  for (const { label, url, state } of visits) {
    const context = await browser.newContext({ ...options, storageState: state, extraHTTPHeaders: { "x-forwarded-for": randomIp() } });
    const page = await context.newPage();
    await page.goto(url);
    await page.locator("h1").waitFor();
    problems.push(...(await check(page)).map((p) => `${label}: ${p}`));
    await context.close();
  }
  return problems;
}

// What the rules below need from the page: its visible text, fields and buttons with their computed
// colours. Closed <details> are opened first, so what they hold is checked too.
function inspect(page: Page) {
  return page.evaluate(() => {
    document.querySelectorAll("details").forEach((d) => (d.open = true));
    const canvas = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
    const rgba = (css: string) => {
      canvas.clearRect(0, 0, 1, 1);
      canvas.fillStyle = css;
      canvas.fillRect(0, 0, 1, 1);
      const [r, g, b, a] = canvas.getImageData(0, 0, 1, 1).data;
      return [r, g, b, a / 255];
    };
    const over = (top: number[], under: number[]) => [0, 1, 2].map((i) => top[i] * top[3] + under[i] * (1 - top[3]));
    // The colour behind an element's content: every background from the root down, laid over white.
    const behind = (el: Element | null): number[] =>
      el ? over(rgba(getComputedStyle(el).backgroundColor), behind(el.parentElement)) : [255, 255, 255];
    const lum = (c: number[]) =>
      [0.2126, 0.7152, 0.0722].reduce((sum, weight, i) => {
        const s = c[i] / 255;
        return sum + weight * (s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4);
      }, 0);
    const contrast = (a: number[], b: number[]) => {
      const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
      return Math.round(((hi + 0.05) / (lo + 0.05)) * 100) / 100;
    };
    const describe = (el: Element) =>
      `<${el.tagName.toLowerCase()}> "${(el.textContent || el.getAttribute("name") || "").trim().slice(0, 30)}"`;
    const visible = [...document.body.querySelectorAll<HTMLElement>("*")].filter(
      (el) => el.checkVisibility() && !el.matches("script, style, option, next-route-announcer"),
    );

    const text = visible
      .filter(
        (el) =>
          !el.matches(":disabled") &&
          (el.matches('select, textarea, input:not([type="hidden"], [type="radio"], [type="checkbox"])') ||
            [...el.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && n.textContent!.trim() !== "")),
      )
      .map((el) => {
        const style = getComputedStyle(el);
        const background = behind(el);
        return { what: describe(el), size: parseFloat(style.fontSize), ratio: contrast(over(rgba(style.color), background), background) };
      });

    // The contrast of an element's fill and border against what surrounds it.
    const edges = (el: Element, pseudo?: string) => {
      const style = getComputedStyle(el, pseudo);
      const around = behind(pseudo ? el : el.parentElement);
      const fill = contrast(over(rgba(style.backgroundColor), around), around);
      const border =
        parseFloat(style.borderTopWidth) >= 1 && style.borderTopStyle !== "none"
          ? contrast(over(rgba(style.borderTopColor), around), around)
          : 1;
      return { fill, border };
    };

    const fields = visible
      .filter((el) => el.matches('select, textarea, input:not([type="hidden"], [type="file"], [type="submit"], [type="radio"], [type="checkbox"])'))
      .map((el) => ({ what: describe(el), ...edges(el) }));
    const buttons = visible
      .filter((el) => el.matches('button, summary, input[type="submit"], input[type="button"], input[type="reset"]'))
      .map((el) => ({ what: describe(el), ...edges(el) }))
      .concat(
        visible.filter((el) => el.matches('input[type="file"]')).map((el) => ({ what: "file button", ...edges(el, "::file-selector-button") })),
      );
    const forms = [...document.querySelectorAll("form")].map((form) => ({
      what: describe(form.querySelector("button") ?? form),
      filled: [...form.querySelectorAll("button")].filter((b) => edges(b).fill >= 3).map((b) => b.textContent!.trim()),
    }));
    return {
      background: getComputedStyle(document.body).backgroundColor,
      scheme: getComputedStyle(document.documentElement).colorScheme,
      text,
      fields,
      buttons,
      forms,
    };
  });
}

test("every page is dark with either system setting, with large readable text", async ({ browser }) => {
  test.setTimeout(120_000);
  for (const colorScheme of ["light", "dark"] as const) {
    const problems = await problemsOn(
      browser,
      [...visitors, ...members],
      async (page) => {
        const seen = await inspect(page);
        return [
          ...(seen.background === PAGE_BG && seen.scheme === "dark" ? [] : [`page is ${seen.background}, color-scheme ${seen.scheme}`]),
          ...seen.text.filter((t) => t.ratio < 7).map((t) => `${t.what} text is ${t.ratio}:1`),
          ...seen.text.filter((t) => t.size < 16).map((t) => `${t.what} text is ${t.size}px`),
          ...seen.fields.filter((f) => f.border < 3).map((f) => `${f.what} border is ${f.border}:1`),
        ];
      },
      { colorScheme },
    );
    expect(problems, `system setting ${colorScheme}`).toEqual([]);
  }
});

test("only a form's main action is filled", async ({ browser }) => {
  test.setTimeout(120_000);
  const crowded = await problemsOn(browser, [...visitors, ...members], async (page) =>
    (await inspect(page)).forms.filter((f) => f.filled.length > 1).map((f) => `a form has ${f.filled.length} filled buttons: ${f.filled}`),
  );
  expect(crowded).toEqual([]);

  const main: [Visit, string][] = [
    [visitors[1], "Log in"],
    [visitors[2], "Create account"],
    [visitors[3], "Send reset link"],
    [clientProject, "Approve"],
  ];
  for (const [visit, label] of main) {
    const filled = await problemsOn(browser, [visit], async (page) => (await inspect(page)).forms.flatMap((f) => f.filled));
    expect(filled).toEqual([`${visit.label}: ${label}`]);
  }
});

test("both typefaces come from Porchlet, and no font from another host", async ({ browser }) => {
  test.setTimeout(60_000);
  const problems = await problemsOn(browser, [visitors[1]], async (page) => {
    const fonts: string[] = [];
    page.on("request", (r) => {
      if (r.resourceType() === "font" || r.resourceType() === "stylesheet") fonts.push(r.url());
    });
    await page.reload({ waitUntil: "networkidle" });
    const seen = await page.evaluate(async () => {
      await document.fonts.ready;
      // Firefox and WebKit give computed family lists without the quotes Chromium keeps.
      const unquoted = (family: string) => family.replaceAll('"', "");
      const families = (selector: string) => unquoted(getComputedStyle(document.querySelector(selector)!).fontFamily);
      return {
        loaded: [...document.fonts].filter((f) => f.status === "loaded").map((f) => unquoted(f.family)),
        heading: families("h1"),
        body: families("body"),
        field: families("input[type=email]"),
      };
    });
    const origin = new URL(page.url()).origin;
    return [
      ...["Libre Caslon Display", "Hanken Grotesk"].filter((f) => !seen.loaded.includes(f)).map((f) => `${f} not loaded`),
      ...(seen.heading.startsWith("Libre Caslon Display") ? [] : [`heading uses ${seen.heading}`]),
      ...(seen.body.startsWith("Hanken Grotesk") ? [] : [`text uses ${seen.body}`]),
      ...(seen.field.startsWith("Hanken Grotesk") ? [] : [`fields use ${seen.field}`]),
      ...fonts.filter((url) => new URL(url).origin !== origin).map((url) => `asked ${url}`),
    ];
  });
  expect(problems).toEqual([]);
});

test("at 320px no page scrolls sideways, the focus ring shows and axe finds nothing serious", async ({ browser }) => {
  test.setTimeout(150_000);
  const problems = await problemsOn(
    browser,
    [...visitors, ...members],
    async (page) => {
      const found: string[] = [];
      const stops = await page.locator("a[href], button, input:not([type=hidden]), select, textarea, summary").count();
      for (let i = 0; i < stops; i++) {
        await page.keyboard.press("Tab");
        const ring = await page.evaluate(() => {
          const el = document.activeElement as HTMLElement;
          if (el === document.body) return null;
          const style = getComputedStyle(el);
          return { what: `<${el.tagName.toLowerCase()}> "${el.textContent?.trim().slice(0, 30)}"`, style: style.outlineStyle, width: parseFloat(style.outlineWidth), color: style.outlineColor };
        });
        if (ring && !(ring.style !== "none" && ring.width >= 2 && ring.color === RING)) {
          found.push(`${ring.what} has no focus ring (${ring.style} ${ring.width}px ${ring.color})`);
        }
      }
      await page.evaluate(() => document.querySelectorAll("details").forEach((d) => (d.open = true)));
      const width = await page.evaluate(() => document.documentElement.scrollWidth);
      if (width > 320) found.push(`scrolls sideways: ${width}px wide`);
      // Evaluated, not added as a script tag, which the security policy would refuse.
      await page.evaluate(axe.source);
      const serious = await page.evaluate(async () => {
        const result = await (window as unknown as { axe: typeof import("axe-core") }).axe.run(document);
        return result.violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => `axe ${v.id}: ${v.nodes[0]?.target}`);
      });
      return [...found, ...serious];
    },
    { viewport: { width: 320, height: 720 } },
  );
  expect(problems).toEqual([]);
});

test("signed-out pages carry a preview picture, and no page's description names a workspace", async ({ browser, baseURL }) => {
  test.setTimeout(120_000);
  const meta = (page: Page) =>
    page.evaluate(() => {
      const content = (selector: string) => document.querySelector(selector)?.getAttribute("content") ?? "";
      return {
        image: content('meta[property="og:image"]'),
        description: content('meta[name="description"]'),
        shared: [content('meta[property="og:title"]'), content('meta[property="og:description"]')],
      };
    });

  // /no-such-page is a 404: nobody shares it.
  const signedOut = await problemsOn(browser, visitors.slice(0, -1), async (page) => {
    const { image, description } = await meta(page);
    if (!image) return ["no og:image"];
    const picture = await page.request.get(new URL(new URL(image, baseURL).pathname + new URL(image, baseURL).search, baseURL).toString());
    return [
      ...(picture.status() === 200 && picture.headers()["content-type"]?.startsWith("image/") ? [] : [`preview picture answers ${picture.status()}`]),
      ...(description ? [] : ["no description"]),
    ];
  });
  expect(signedOut).toEqual([]);

  const named = await problemsOn(browser, members, async (page) => {
    const { description, shared } = await meta(page);
    return [
      ...(description ? [] : ["no description"]),
      ...[description, ...shared].filter((text) => names.some((name) => text.includes(name))).map((text) => `names it: ${text}`),
    ];
  });
  expect(named).toEqual([]);
});

test("every button has a fill or a border that shows", async ({ browser }) => {
  test.setTimeout(120_000);
  const problems = await problemsOn(browser, [...visitors, ...members], async (page) => {
    const seen = await inspect(page);
    return [
      ...(seen.background === PAGE_BG ? [] : [`page is ${seen.background}`]),
      ...seen.buttons.filter((b) => b.fill < 3 && b.border < 3).map((b) => `${b.what}: fill ${b.fill}:1, border ${b.border}:1`),
    ];
  });
  expect(problems).toEqual([]);
});
