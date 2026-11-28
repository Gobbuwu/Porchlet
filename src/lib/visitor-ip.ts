// The visitor IP for Porchlet's own rate limits (ADR 0015, ADR 0029). src/proxy.ts reads it from
// X-Forwarded-For where it runs, right behind the first host, and hands it to the app in
// VISITOR_IP_HEADER, replacing any value the browser sent. Hosts can add hops after the proxy, and
// on Netlify their number differs by route (measured, ADR 0029), so the app never reads
// X-Forwarded-For itself.

type Env = Readonly<Record<string, string | undefined>>;

export const VISITOR_IP_HEADER = "x-porchlet-visitor-ip";

// How many hosts in front of the proxy append their own entry to X-Forwarded-For, or null when
// TRUSTED_PROXY_HOPS is set but isn't a whole number from 1 to 10 (the limits then refuse every
// attempt: a guessed count could share or open them). 1 by default: Vercel replaces the header with
// the one address it saw ("we currently overwrite the X-Forwarded-For header", vercel.com/docs/
// edge-network/headers/request-headers), and Netlify's CDN appends the visitor's address before
// the edge function that runs the proxy (measured, ADR 0029).
export function trustedHops(env: Env = process.env): number | null {
  const setting = env.TRUSTED_PROXY_HOPS;
  if (setting === undefined || setting === "") return 1;
  if (!/^[0-9]{1,2}$/.test(setting)) return null;
  const hops = Number(setting);
  return hops >= 1 && hops <= 10 ? hops : null;
}

// The X-Forwarded-For entry the first trusted host added, counted from the end. Entries before it
// are whatever the browser sent. With fewer entries than hops, the first one is the closest to the
// visitor that exists. With no host in front (a bare `next start`), every entry is the browser's,
// so a client can pick its own bucket there (ADR 0015, gaps). Null when TRUSTED_PROXY_HOPS is
// invalid. Called by the proxy only.
export function clientIp(headers: Headers, env: Env = process.env): string | null {
  const hops = trustedHops(env);
  if (hops === null) return null;
  const entries = (headers.get("x-forwarded-for") ?? "")
    .split(",")
    .map((e) => e.trim())
    .filter(Boolean);
  const entry = entries[Math.max(0, entries.length - hops)];
  return entry?.slice(0, 64) || "unknown";
}

// The proxy can run more than once for one request: on Netlify, some routes run it at the edge and
// again in the server function, where hosts have added more hops (measured, ADR 0029). So the first
// run signs the address with RATE_LIMIT_KEY (HMAC-SHA256), later runs keep a value whose signature
// checks out, and the app uses only such a value. A browser can't make a valid one: the key is
// server-only and the signed value is never sent back.
const encoder = new TextEncoder();

async function hmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

const message = (ip: string) => encoder.encode(`porchlet-visitor-ip:${ip}`);

/** `<ip> <signature>` for VISITOR_IP_HEADER. */
export async function signVisitorIp(ip: string, secret: string): Promise<string> {
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", await hmacKey(secret), message(ip)));
  return `${ip} ${Array.from(mac, (b) => b.toString(16).padStart(2, "0")).join("")}`;
}

/** The address in VISITOR_IP_HEADER if its signature checks out, else null. */
export async function visitorIp(headers: Headers, secret: string | undefined = process.env.RATE_LIMIT_KEY): Promise<string | null> {
  const value = headers.get(VISITOR_IP_HEADER) ?? "";
  const space = value.lastIndexOf(" ");
  if (!secret || space < 1) return null;
  const ip = value.slice(0, space);
  const hex = value.slice(space + 1);
  if (!/^[0-9a-f]{64}$/.test(hex)) return null;
  const mac = Uint8Array.from(hex.match(/../g)!, (b) => parseInt(b, 16));
  return (await crypto.subtle.verify("HMAC", await hmacKey(secret), mac, message(ip))) ? ip : null;
}
