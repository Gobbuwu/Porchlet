import { readFileSync } from "node:fs";
import { expect, type BrowserContext, type Page } from "@playwright/test";
import { totpCode } from "../support/totp";
import { fillLogin } from "../support/users";

// What the hosted specs share. Unlike e2e/support, nothing here may need mail, a Supabase key or a
// database: only the site's own pages.

/** HOSTED_URL as a bare origin. Plain http only for a local stack. */
export function hostedUrl(): string {
  const value = process.env.HOSTED_URL;
  if (!value) throw new Error("set HOSTED_URL to the deployment's address (e2e/hosted/README.md)");
  const url = new URL(value);
  if (url.protocol !== "https:" && !isLoopback(url)) throw new Error("HOSTED_URL must be https:// (http only on loopback)");
  return url.origin;
}

export function isLoopback(url: URL = new URL(process.env.HOSTED_URL!)): boolean {
  return url.hostname === "127.0.0.1" || url.hostname === "localhost";
}

export function bypassHeaders(): Record<string, string> {
  const secret = process.env.HOSTED_BYPASS;
  return secret ? { "x-vercel-protection-bypass": secret, "x-vercel-set-bypass-cookie": "true" } : {};
}

/** Signs a context out. A protected preview lets the browser in by its own `_vercel_jwt` cookie, so
 * that one stays: without it the next page is Vercel's login. */
export async function signOut(context: BrowserContext): Promise<void> {
  await context.clearCookies({ name: /^(?!_vercel_)/ });
}

export type Account = { email: string; password: string };
export type Creds = { admin: Account; browsers: Record<string, { client: Account; outsider: Account; leaver: Account }> };

export function creds(): Creds {
  const path = process.env.HOSTED_CREDS;
  if (!path) throw new Error("set HOSTED_CREDS to the path of creds.json (e2e/hosted/README.md)");
  return JSON.parse(readFileSync(path, "utf8")) as Creds;
}

/** Scripts the hosts add to pages; Porchlet's CSP blocks them (M2.md section 16 for Netlify). */
export const HOST_INJECTED = /\/\.netlify\/|vercel\.live/;

export async function logIn(page: Page, user: Account, lands: RegExp = /\/w$/) {
  await page.goto("/login");
  await fillLogin(page, user.email, user.password);
  await expect(page, `log in as ${user.email} (if it fails: re-run hosted-check-setup.sql)`).toHaveURL(lands);
}

export async function logOut(page: Page) {
  await page.goto("/w");
  await page.getByRole("button", { name: "Log out" }).click();
  await expect(page).toHaveURL(/\/login\?notice=signed-out&form=log-out$/);
}

/** A status message; other forms on the page may still show their own. */
export async function expectNotice(page: Page, text: string | RegExp) {
  await expect(page.getByRole("status").filter({ hasText: text })).toBeVisible();
}

export async function expectNotFound(page: Page, path: string) {
  await page.goto(path);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Page not found");
}

/** The codes of one factor: the current step's, never the same step twice (a code is good once). */
export class Codes {
  private last = 0;
  constructor(readonly secret: string) {}

  async next(): Promise<string> {
    for (;;) {
      const now = Date.now() / 1000;
      const step = Math.floor(now / 30);
      // Not in the last seconds of a step, so the code is still current when it arrives.
      if (step > this.last && now % 30 < 25) {
        this.last = step;
        return totpCode(this.secret, Math.floor(now));
      }
      await new Promise((r) => setTimeout(r, 500));
    }
  }

  wrong(): string {
    const now = Math.floor(Date.now() / 1000);
    const right = [-30, 0, 30].map((o) => totpCode(this.secret, now + o));
    return ["000000", "111111", "222222", "333333"].find((c) => !right.includes(c))!;
  }
}

/** Enrols a factor through /settings, as a person would, and returns its codes. */
export async function enrol(page: Page, name: string, password: string, first: boolean): Promise<Codes> {
  await page.goto("/settings");
  await page.getByLabel("Name of this authenticator").fill(name);
  await page.getByRole("region", { name: "Two-factor sign-in" }).getByLabel("Current password").fill(password);
  await page.getByRole("button", { name: first ? "Set up two-factor sign-in" : "Add another authenticator" }).click();
  await expect(page.getByRole("img", { name: "QR code for your authenticator app" })).toBeVisible();
  const codes = new Codes((await page.getByLabel("Secret key").inputValue()).replace(/\s/g, ""));
  await page.getByLabel("Code from your authenticator app").fill(await codes.next());
  await page.getByRole("button", { name: "Turn on" }).click();
  await expectNotice(page, "Two-factor sign-in is on.");
  return codes;
}

export async function removeAuthenticator(page: Page, name: string, codes: Codes) {
  await page.goto("/settings");
  const item = page.getByRole("list", { name: "Authenticators" }).getByRole("listitem", { name, exact: true });
  await item.getByLabel("Code from this authenticator").fill(await codes.next());
  await item.getByRole("button", { name: "Remove" }).click();
}

/**
 * The token of the invite link the owner's page shows. The link's origin is the deployment's
 * SITE_URL, which on a preview may differ from HOSTED_URL, so the specs open only its path.
 */
export async function inviteLinkPath(page: Page, not?: string): Promise<string> {
  const field = page.getByLabel("Invite link");
  await expect(field).toHaveValue(/\/invite\?token=[0-9a-f]{64}$/);
  if (not) await expect.poll(async () => pathOf(await field.inputValue())).not.toBe(not);
  return pathOf(await field.inputValue());
}

function pathOf(link: string): string {
  const url = new URL(link);
  return url.pathname + url.search;
}
