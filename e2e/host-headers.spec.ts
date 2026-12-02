import { readdirSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { expect, test } from "@playwright/test";
import { FORM_PAGES, isFormPage } from "../src/lib/form-pages";
import { isHttps } from "../src/lib/http";
import { clientIp, signVisitorIp, trustedHops, VISITOR_IP_HEADER, visitorIp } from "../src/lib/visitor-ip";

// How the app reads the hosts' forwarding headers (ADR 0029). No browser or server: these call the
// functions directly, so CI checks the cases that the local stack can't produce.

const xff = (value: string) => new Headers({ "x-forwarded-for": value });

test("the proxy takes the entry the first trusted host added", () => {
  // One host in front of the proxy (Vercel overwrites the header; Netlify's CDN and an appending
  // nginx append the address they saw): the last entry.
  expect(clientIp(xff("198.51.100.1"), {})).toBe("198.51.100.1");
  expect(clientIp(xff("203.0.113.9, 198.51.100.1"), {})).toBe("198.51.100.1");
  // Fewer entries than hops: the first one.
  expect(clientIp(xff("198.51.100.1"), { TRUSTED_PROXY_HOPS: "2" })).toBe("198.51.100.1");
  // The setting counts hosts from the end; empty entries don't count.
  expect(clientIp(xff("a, 198.51.100.1, b, c"), { TRUSTED_PROXY_HOPS: "3" })).toBe("198.51.100.1");
  expect(clientIp(xff("203.0.113.9, 198.51.100.1, , "), {})).toBe("198.51.100.1");
  expect(clientIp(new Headers(), {})).toBe("unknown");
  // Netlify's variables no longer change the count: the proxy runs before Netlify's later hops.
  expect(trustedHops({ SITE_ID: "909d21e5-ed9b-4828-901d-34b8d1e26824", SITE_NAME: "porchlet" })).toBe(1);
});

test("the app uses only an address the proxy signed", async () => {
  const key = "k".repeat(32); // a made-up key, built at run time so it reads as no secret
  const signed = await signVisitorIp("198.51.100.1", key);
  const ip = (value: string, secret = key) => visitorIp(new Headers({ [VISITOR_IP_HEADER]: value }), secret);
  expect(await ip(signed)).toBe("198.51.100.1");
  expect(await ip(await signVisitorIp("2001:db8::1", key))).toBe("2001:db8::1");
  // A browser's own value, another key, a changed address or a missing key: none count.
  expect(await ip("198.51.100.1")).toBeNull();
  expect(await ip(await signVisitorIp("198.51.100.1", "j".repeat(32)))).toBeNull();
  expect(await ip(signed.replace("198.51.100.1", "198.51.100.2"))).toBeNull();
  expect(await ip(signed, "")).toBeNull();
  expect(await ip("")).toBeNull();
  expect(await visitorIp(xff("203.0.113.9"), key)).toBeNull();
  // Old values don't count, so a value that leaked can't be replayed later.
  const t = Date.UTC(2026, 10, 28, 12);
  const at = async (now: number) =>
    visitorIp(new Headers({ [VISITOR_IP_HEADER]: await signVisitorIp("198.51.100.1", key, t) }), key, now);
  expect(await at(t + 60_000)).toBe("198.51.100.1");
  expect(await at(t + 61_000)).toBeNull();
  expect(await at(t - 60_000)).toBe("198.51.100.1");
  expect(await at(t - 61_000)).toBeNull();
});

test("an invalid TRUSTED_PROXY_HOPS refuses instead of guessing", () => {
  for (const bad of ["0", "11", "two", "2.0", " 2", "0x2", "1e0", "-1"]) {
    expect(trustedHops({ TRUSTED_PROXY_HOPS: bad }), bad).toBeNull();
    expect(clientIp(xff("198.51.100.1"), { TRUSTED_PROXY_HOPS: bad }), bad).toBeNull();
  }
  expect(trustedHops({ TRUSTED_PROXY_HOPS: "10" })).toBe(10);
  expect(trustedHops({ TRUSTED_PROXY_HOPS: "" })).toBe(1);
});

test("HTTPS: the header when a host sends it, else the request URL", () => {
  const https = new URL("https://porchlet.example/w");
  const http = new URL("http://127.0.0.1:3000/w");
  const proto = (value: string) => new Headers({ "x-forwarded-proto": value });
  // Netlify's edge function: no header, an https:// URL (ADR 0029).
  expect(isHttps(new Headers(), https)).toBe(true);
  expect(isHttps(new Headers(), http)).toBe(false);
  expect(isHttps(new Headers())).toBe(false);
  // Next.js's own test on the header, which the Server Actions also use without a URL.
  expect(isHttps(proto("https"))).toBe(true);
  expect(isHttps(proto("http, https"))).toBe(true);
  expect(isHttps(proto("http"))).toBe(false);
  // A header that says http wins over the URL, as it does for the Server Actions.
  expect(isHttps(proto("http"), https)).toBe(false);
});

test("FORM_PAGES lists exactly the pages that can post a form or call a Server Action", () => {
  // Server Actions and form posts go to the path of the page they run on, and the proxy refuses a
  // POST anywhere outside FORM_PAGES (ADR 0029, decision 3). So the check starts from what can post
  // (every "use server" module, and every file that renders a <form> or a formAction button) and
  // follows the imports up to the files Next.js routes. Each of those must be a page, so that its path
  // is known: a layout, not-found page or route handler that reaches one runs on other paths, and
  // fails here until the proxy's rule is extended for it.
  const src = join(__dirname, "../src");
  // Every extension TypeScript compiles here (tsconfig.json: allowJs, **/*.mts), so a page or an
  // action module written in JavaScript is seen too.
  const EXTS = [".ts", ".tsx", ".js", ".jsx", ".mts", ".cts", ".mjs", ".cjs"];
  const CODE = /\.[cm]?[jt]sx?$/;
  const files = readdirSync(src, { recursive: true, encoding: "utf8" })
    .filter((f) => CODE.test(f))
    .map((f) => f.split(/[\\/]/).join("/"));
  const text = new Map(files.map((f) => [f, readFileSync(join(src, f), "utf8")]));
  const known = new Set(files);
  const resolve = (from: string, spec: string): string | null => {
    let base: string;
    if (spec.startsWith("@/")) base = spec.slice(2);
    else if (spec.startsWith(".")) base = posix.normalize(posix.join(posix.dirname(from), spec));
    else return null; // a package
    if (/\.(?:css|json|svg|png|txt)$/.test(spec)) return null; // not code
    for (const ext of ["", ...EXTS, ...EXTS.map((e) => `/index${e}`)]) if (known.has(base + ext)) return base + ext;
    throw new Error(`${from}: can't resolve ${spec}`);
  };
  const importers = new Map<string, string[]>(files.map((f) => [f, []]));
  for (const [file, body] of text)
    for (const [, spec] of body.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*)["']([^"']+)["']/g)) {
      const target = resolve(file, spec);
      if (target) importers.get(target)!.push(file);
    }

  // A module whose first statement, after any comments, is "use server". Skipped in a loop rather
  // than with one regular expression, which could backtrack badly on nested comments.
  const startsWithUseServer = (body: string) => {
    let rest = body;
    for (;;) {
      rest = rest.trimStart();
      if (rest.startsWith("//")) rest = rest.slice(rest.indexOf("\n") + 1 || rest.length);
      else if (rest.startsWith("/*")) rest = rest.includes("*/", 2) ? rest.slice(rest.indexOf("*/", 2) + 2) : "";
      else return /^["']use server["']/.test(rest);
    }
  };
  const actionModules = files.filter((f) => startsWithUseServer(text.get(f)!));
  expect(actionModules.length, "Server Action modules found").toBeGreaterThan(0);
  for (const [file, body] of text) {
    // An action declared inside a component isn't a module the walk can start from.
    if (!actionModules.includes(file)) expect(body, `${file} declares an inline Server Action`).not.toMatch(/["']use server["']/);
    // Only GET route handlers: a POST one would be another endpoint the proxy refuses.
    if (/(^|\/)route\.[cm]?[jt]sx?$/.test(file))
      expect(body, `${file} handles more than GET and HEAD`).not.toMatch(/export[^;]*\b(?:POST|PUT|PATCH|DELETE|OPTIONS)\b/);
  }
  const seeds = [...actionModules, ...files.filter((f) => /<form\b|\bformAction=/.test(text.get(f)!))];

  const route = (file: string) =>
    "/" +
    file
      .split("/")
      .slice(1, -1) // "app/" and the page file
      .filter((part) => !/^\(.*\)$/.test(part))
      .map((part) => {
        if (part === "[wid]") return "00000000-0000-4000-8000-000000000000";
        if (part === "[pid]") return "00000000-0000-4000-8000-000000000001";
        if (part.startsWith("[")) throw new Error(`${file}: no sample value for ${part}`);
        return part;
      })
      .join("/");
  const posting = new Set<string>();
  const seen = new Set<string>();
  const queue = [...seeds];
  while (queue.length) {
    const file = queue.shift()!;
    if (seen.has(file)) continue;
    seen.add(file);
    const up = importers.get(file)!;
    if (/^app\/(.+\/)?page\.[jt]sx?$/.test(file)) posting.add(route(file));
    else if (up.length === 0) {
      // An unused action module is in no page's bundle; anything else at the top must be a page.
      if (!actionModules.includes(file)) throw new Error(`${file} can post a form but isn't reached only from pages`);
    } else queue.push(...up);
  }
  expect(posting.size, "pages that post found").toBeGreaterThan(0);
  for (const path of posting) expect(isFormPage(path), `${path} can post`).toBe(true);
  const listed = new Set([...posting].map((p) => (p.startsWith("/w/") ? "/w/<uuid>" : p)));
  for (const path of FORM_PAGES) expect(listed.has(path), `${path} is listed but can't post`).toBe(true);
  expect(listed.has("/w/<uuid>"), "/w/<uuid> (matched in isFormPage) can post").toBe(true);
});
