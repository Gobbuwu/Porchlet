import { expect, test } from "@playwright/test";

// #247: Porchlet sets its own button colours for light and dark, so no browser's default
// button style (seen in Opera GX: white text on light grey) decides whether a button is readable.
// Spec #299 (D3, #301): a button has one of two styles, the plain one (--button-*) or the one main
// action's (--primary-*). The main one may be absent from :root until a page uses it.

type RGB = [number, number, number];

function parse(css: string): RGB {
  const m = css.match(/rgba?\(\s*([\d.]+)[ ,]+([\d.]+)[ ,]+([\d.]+)/);
  if (!m) throw new Error(`not an rgb colour: ${css}`);
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function luminance([r, g, b]: RGB): number {
  const lin = (c: number) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function contrast(a: RGB, b: RGB): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

for (const colorScheme of ["light", "dark"] as const) {
  test(`buttons use Porchlet's own readable colours (${colorScheme})`, async ({ browser }) => {
    const context = await browser.newContext({ colorScheme });
    const page = await context.newPage();
    await page.goto("/login");
    const buttons = page.locator("button");
    expect(await buttons.count()).toBeGreaterThan(0);

    const seen = await page.evaluate(() => {
      // Resolve a custom property to a computed rgb() by painting it on a probe element.
      const probe = document.createElement("div");
      document.body.append(probe);
      const resolve = (value: string) => {
        probe.style.color = value;
        return getComputedStyle(probe).color;
      };
      const root = getComputedStyle(document.documentElement);
      const vars = Object.fromEntries(
        ["button", "primary"]
          .flatMap((style) => ["text", "bg", "border"].map((part) => `--${style}-${part}`))
          .map((name) => [name, root.getPropertyValue(name).trim()]),
      );
      const resolved = Object.fromEntries(Object.entries(vars).map(([k, v]) => [k, v ? resolve(v) : ""]));
      let page = getComputedStyle(document.body).backgroundColor;
      if (page === "rgba(0, 0, 0, 0)") page = resolve("Canvas");
      probe.remove();
      const buttons = [...document.querySelectorAll("button")].map((b) => {
        const s = getComputedStyle(b);
        return { text: b.textContent, color: s.color, bg: s.backgroundColor, border: s.borderTopColor };
      });
      return { vars, resolved, page, buttons };
    });

    for (const name of ["--button-text", "--button-bg", "--button-border"]) {
      expect(seen.vars[name], `${name} is set on :root`).not.toBe("");
    }
    const styles = ["button", "primary"]
      .filter((style) => seen.vars[`--${style}-bg`] !== "")
      .map((style) => ["text", "bg", "border"].map((part) => seen.resolved[`--${style}-${part}`]).join(" | "));
    for (const b of seen.buttons) {
      expect(styles, `${b.text}: one of Porchlet's button styles`).toContain([b.color, b.bg, b.border].join(" | "));
      expect(contrast(parse(b.color), parse(b.bg)), `${b.text}: text contrast (SC 1.4.3)`).toBeGreaterThanOrEqual(4.5);
      // A filled button needs no border: its fill is the visible edge (spec #299 D20).
      const edge = Math.max(contrast(parse(b.border), parse(seen.page)), contrast(parse(b.bg), parse(seen.page)));
      expect(edge, `${b.text}: border or fill against page (SC 1.4.11)`).toBeGreaterThanOrEqual(3);
    }
    await context.close();
  });
}
