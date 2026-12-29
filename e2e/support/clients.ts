import { readFileSync } from "node:fs";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { expect, type BrowserContext } from "@playwright/test";

// The only place the E2E tests build a Supabase client (issue #107). Four kinds, by who is calling:
//   publicClient()      the publishable key, nobody signed in (anyone with the key can do this)
//   userClient(ctx)     the publishable key plus the access token of a browser's session: REST
//                       and Storage calls as that user, through RLS, without touching the session
//   sessionClient(ctx)  the same user, with the session loaded, for Supabase Auth calls that act
//                       on it (updateUser, signOut)
//   secretClient()      the local stack's secret key: Storage and Auth admin calls behind the app's back
// None keeps a session of its own or refreshes tokens, so a helper never rotates the browser's.

const CLIENT_OPTIONS = { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } };

function envFile(): Record<string, string> {
  return Object.fromEntries(
    readFileSync(".env.local", "utf8")
      .split("\n")
      .filter((l) => l.includes("="))
      .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1).trim()]),
  );
}

// The app's Supabase settings, from the .env.local that scripts/e2e/write-env.sh writes.
export function supabaseEnv(): { url: string; key: string } {
  const env = envFile();
  return { url: env.NEXT_PUBLIC_SUPABASE_URL, key: env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY };
}

// Records a password check for a session, as the app's server does (ADR 0072), so that a test can
// enrol or remove a factor through Supabase Auth itself.
export async function recordIdentityCheck(accessToken: string): Promise<void> {
  const { url, key } = supabaseEnv();
  const res = await fetch(`${url}/rest/v1/rpc/record_identity_check`, {
    method: "POST",
    headers: { apikey: key, authorization: `Bearer ${accessToken}`, "content-type": "application/json" },
    body: JSON.stringify({ p_key: envFile().RATE_LIMIT_KEY }),
  });
  expect(await res.json(), "record_identity_check").toBe(true);
}

// The local stack's secret key, from the same file: only the tests read Storage behind the app's
// back, to show what is (not) there.
export function secretKey(): string {
  const key = envFile().SUPABASE_SECRET_KEY;
  if (!key) throw new Error("no SUPABASE_SECRET_KEY in .env.local: run scripts/e2e/write-env.sh");
  return key;
}

export function publicClient(): SupabaseClient {
  const { url, key } = supabaseEnv();
  return createClient(url, key, CLIENT_OPTIONS);
}

export function secretClient(): SupabaseClient {
  const { url } = supabaseEnv();
  return createClient(url, secretKey(), CLIENT_OPTIONS);
}

export type Session = { access_token: string; refresh_token: string; expires_at: number };

// @supabase/ssr stores the session as "base64-" + base64url(JSON), split into .0, .1, ... when
// large. Plain-HTTP runs use the bare cookie name.
export async function sessionCookies(context: BrowserContext) {
  const cookies = (await context.cookies()).filter((c) => /^porchlet-auth(\.\d+)?$/.test(c.name));
  return cookies.sort((a, b) => a.name.localeCompare(b.name));
}

export async function readSession(context: BrowserContext): Promise<Session> {
  const raw = (await sessionCookies(context)).map((c) => c.value).join("");
  expect(raw.startsWith("base64-"), "session cookie format").toBe(true);
  return JSON.parse(Buffer.from(raw.slice(7), "base64url").toString("utf8")) as Session;
}

export async function userClient(context: BrowserContext): Promise<SupabaseClient> {
  const { url, key } = supabaseEnv();
  const { access_token } = await readSession(context);
  return createClient(url, key, { ...CLIENT_OPTIONS, global: { headers: { authorization: `Bearer ${access_token}` } } });
}

export async function sessionClient(context: BrowserContext): Promise<SupabaseClient> {
  const client = publicClient();
  const { access_token, refresh_token } = await readSession(context);
  const { error } = await client.auth.setSession({ access_token, refresh_token });
  expect(error, "load the browser's session").toBeNull();
  return client;
}
