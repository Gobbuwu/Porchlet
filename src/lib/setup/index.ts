// The pure parts of the setup wizard's Management API client (ADR 0056, spec #147 D2 and D3): no
// `next/*` or `server-only` import, so e2e/setup-client.spec.ts loads it in plain Node.

export { BUNDLED_MIGRATIONS } from "./generated";

type Env = Readonly<Record<string, string | undefined>>;

const REF = /^[a-z0-9]{1,64}$/;

/**
 * The Supabase project's ref (ADR 0056 decision 2): SUPABASE_PROJECT_REF when it is set (a project
 * behind a custom domain), else the first label of `<ref>.supabase.co` in NEXT_PUBLIC_SUPABASE_URL.
 * It goes into a URL path, so it must match ^[a-z0-9]{1,64}$.
 */
export function projectRef(env: Env): { ref: string } | { error: "project-ref-unknown" } {
  const unknown = { error: "project-ref-unknown" } as const;
  const set = env.SUPABASE_PROJECT_REF;
  if (set !== undefined && set !== "") return REF.test(set) ? { ref: set } : unknown;
  let host: string;
  try {
    host = new URL(env.NEXT_PUBLIC_SUPABASE_URL ?? "").hostname;
  } catch {
    return unknown;
  }
  const label = /^([^.]+)\.supabase\.co$/.exec(host)?.[1];
  return label !== undefined && REF.test(label) ? { ref: label } : unknown;
}

const DEFAULT_BASE = "https://api.supabase.com";

/** True for a host that can only be this machine. `URL.hostname` keeps the brackets of an IPv6 literal. */
export function isLoopbackHost(hostname: string): boolean {
  return hostname === "127.0.0.1" || hostname === "localhost" || hostname === "[::1]";
}

/**
 * The Management API's base URL, without a trailing slash (decision 2): the default, or
 * SUPABASE_MANAGEMENT_API_URL when it is an `https:` URL or a loopback `http:` URL (the tests'
 * fake); null for anything else, so a token never goes to a host the environment picked badly.
 */
export function managementBaseUrl(env: Env): string | null {
  const set = env.SUPABASE_MANAGEMENT_API_URL;
  if (set === undefined || set === "") return DEFAULT_BASE;
  let url: URL;
  try {
    url = new URL(set);
  } catch {
    return null;
  }
  if (url.username || url.password) return null;
  const ok = url.protocol === "https:" || (url.protocol === "http:" && isLoopbackHost(url.hostname));
  if (!ok) return null;
  return `${url.protocol}//${url.host}${url.pathname.replace(/\/+$/, "")}`;
}

/** The bundled versions that are not in `applied`, in the order of `bundled` (decision 3). */
export function pendingMigrations(bundled: readonly string[], applied: readonly string[]): string[] {
  const done = new Set(applied);
  return bundled.filter((v) => !done.has(v));
}
