import { isLoopbackHost } from "./index";
import { trustedHops } from "@/lib/visitor-ip";

type Env = Readonly<Record<string, string | undefined>>;

export type ServerValueRefusal = "proxy-hops-invalid" | "site-url-invalid" | "rate-limit-key-missing";

/**
 * The values the wizard takes from the server's own environment (ADR 0056 decision 3, spec #147
 * D5): TRUSTED_PROXY_HOPS (as the limiter reads it), SITE_URL (an `https:` origin, or a loopback
 * `http:` origin for local runs) and RATE_LIMIT_KEY (at least 32 characters). Needs no I/O.
 */
export function serverValues(env: Env): { siteUrl: string; rateLimitKey: string } | { error: ServerValueRefusal } {
  if (trustedHops(env) === null) return { error: "proxy-hops-invalid" };
  const siteUrl = bareOrigin(env.SITE_URL);
  if (siteUrl === null) return { error: "site-url-invalid" };
  const key = env.RATE_LIMIT_KEY;
  if (key === undefined || key.length < 32) return { error: "rate-limit-key-missing" };
  return { siteUrl, rateLimitKey: key };
}

// `https://host[:port]` or a loopback `http://host[:port]`, with at most a trailing slash: the form
// the Auth settings and the invite links use. null otherwise.
function bareOrigin(value: string | undefined): string | null {
  if (!value) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.username || url.password || url.search || url.hash || url.pathname !== "/") return null;
  if (url.protocol !== "https:" && !(url.protocol === "http:" && isLoopbackHost(url.hostname))) return null;
  return url.origin;
}
