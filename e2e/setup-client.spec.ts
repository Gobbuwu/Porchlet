import { readdirSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test } from "@e2e/support/test";

// M5 issue #149, ADR 0056 decisions 2 and 3, spec #147 D2, D3 (locked, ADR 0049). No page: the
// pure parts of the Management API client. Module contract: `src/lib/setup/index.ts` exports
//   projectRef(env): { ref: string } | { error: "project-ref-unknown" }
//     env: { NEXT_PUBLIC_SUPABASE_URL?, SUPABASE_PROJECT_REF? }. The ref is the first label of the
//     URL's host when the host is `<label>.supabase.co`; otherwise SUPABASE_PROJECT_REF when it is
//     set and not empty; otherwise the error. (Both set with a `.supabase.co` URL: not locked here.)
//   managementBaseUrl(env): string | null
//     env.SUPABASE_MANAGEMENT_API_URL unset or empty gives "https://api.supabase.com"; an `https:`
//     URL or an `http:` URL whose host is loopback (127.0.0.1, localhost, [::1]) is returned
//     without a trailing slash; anything else gives null (refused).
//   BUNDLED_MIGRATIONS: readonly string[]
//     the version (the digits before the first "_") of each file in supabase/migrations/*.sql,
//     ascending, one entry per file.
//   pendingMigrations(bundled, applied): string[]
//     the versions in `bundled` that are not in `applied`, in the order of `bundled`.
// The four are pure: no `next/*` or `server-only` import, so they load in Node. The module is
// loaded with require() by path (Playwright transpiles it and resolves its own `@/` imports), so
// that this file type-checks, and its bytes stay, before and after the module exists.

type Env = Record<string, string | undefined>;
type SetupClient = {
  projectRef(env: Env): { ref: string } | { error: "project-ref-unknown" };
  managementBaseUrl(env: Env): string | null;
  BUNDLED_MIGRATIONS: readonly string[];
  pendingMigrations(bundled: readonly string[], applied: readonly string[]): string[];
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const load = async () => require(resolve("src/lib/setup")) as SetupClient;

const UNKNOWN = { error: "project-ref-unknown" };
const REF = "abcdefghijklmnopqrst";

test.describe("projectRef (AC1, D2)", () => {
  test("takes the first label of a <ref>.supabase.co host", async () => {
    const { projectRef } = await load();
    expect(projectRef({ NEXT_PUBLIC_SUPABASE_URL: `https://${REF}.supabase.co` })).toEqual({ ref: REF });
    expect(projectRef({ NEXT_PUBLIC_SUPABASE_URL: `https://${REF}.supabase.co/` })).toEqual({ ref: REF });
  });

  test("uses SUPABASE_PROJECT_REF when the URL is not a supabase.co host", async () => {
    const { projectRef } = await load();
    expect(projectRef({ NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:24321", SUPABASE_PROJECT_REF: "myref" })).toEqual({ ref: "myref" });
    expect(projectRef({ NEXT_PUBLIC_SUPABASE_URL: "https://auth.example.test", SUPABASE_PROJECT_REF: REF })).toEqual({ ref: REF });
    expect(projectRef({ SUPABASE_PROJECT_REF: REF })).toEqual({ ref: REF });
  });

  test("answers project-ref-unknown when neither gives a ref", async () => {
    const { projectRef } = await load();
    expect(projectRef({})).toEqual(UNKNOWN);
    expect(projectRef({ NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:24321" })).toEqual(UNKNOWN);
    expect(projectRef({ NEXT_PUBLIC_SUPABASE_URL: "https://auth.example.test", SUPABASE_PROJECT_REF: "" })).toEqual(UNKNOWN);
    expect(projectRef({ NEXT_PUBLIC_SUPABASE_URL: "not a url" })).toEqual(UNKNOWN);
  });

  test("a look-alike host is not a supabase.co host", async () => {
    const { projectRef } = await load();
    for (const url of [`https://${REF}.supabase.co.attacker.test`, `https://${REF}-supabase.co`, "https://supabase.co", `https://${REF}.notsupabase.co`]) {
      expect(projectRef({ NEXT_PUBLIC_SUPABASE_URL: url }), url).toEqual(UNKNOWN);
    }
  });
});

test.describe("managementBaseUrl (AC2, D2, T4)", () => {
  test("defaults to the Supabase API", async () => {
    const { managementBaseUrl } = await load();
    expect(managementBaseUrl({})).toBe("https://api.supabase.com");
    expect(managementBaseUrl({ SUPABASE_MANAGEMENT_API_URL: "" })).toBe("https://api.supabase.com");
  });

  test("accepts an https URL and a loopback http URL, without a trailing slash", async () => {
    const { managementBaseUrl } = await load();
    const of = (u: string) => managementBaseUrl({ SUPABASE_MANAGEMENT_API_URL: u });
    expect(of("https://mgmt.example.test")).toBe("https://mgmt.example.test");
    expect(of("https://mgmt.example.test/")).toBe("https://mgmt.example.test");
    expect(of("http://127.0.0.1:4000")).toBe("http://127.0.0.1:4000");
    expect(of("http://127.0.0.1:4000/")).toBe("http://127.0.0.1:4000");
    expect(of("http://localhost:4000")).toBe("http://localhost:4000");
    expect(of("http://[::1]:4000")).toBe("http://[::1]:4000");
  });

  test("refuses everything else", async () => {
    const { managementBaseUrl } = await load();
    for (const url of [
      "http://api.supabase.com",
      "http://example.test",
      "http://127.0.0.1.attacker.test",
      "http://localhost.attacker.test:4000",
      "http://127.0.0.1@attacker.test",
      "http://localhost@attacker.test/",
      "ftp://127.0.0.1",
      "javascript:alert(1)",
      "file:///etc/passwd",
      "//attacker.test",
      "attacker.test",
      "not a url",
    ]) {
      expect(managementBaseUrl({ SUPABASE_MANAGEMENT_API_URL: url }), url).toBeNull();
    }
  });
});

test.describe("migrations (AC3, D3)", () => {
  test("BUNDLED_MIGRATIONS lists the version of each file in supabase/migrations, ascending", async () => {
    const { BUNDLED_MIGRATIONS } = await load();
    const files = readdirSync("supabase/migrations").filter((f) => f.endsWith(".sql"));
    expect(files.length).toBeGreaterThan(0);
    const versions = files.map((f) => f.split("_")[0]).sort();
    expect(versions.every((v) => /^[0-9]{14}$/.test(v))).toBe(true);
    expect([...BUNDLED_MIGRATIONS]).toEqual(versions);
    expect(new Set(BUNDLED_MIGRATIONS).size).toBe(BUNDLED_MIGRATIONS.length);
  });

  test("pendingMigrations returns exactly the bundled versions that are not applied, in bundled order", async () => {
    const { pendingMigrations } = await load();
    const bundled = ["20260101000000", "20260102000000", "20260103000000", "20260104000000"];
    expect(pendingMigrations(bundled, [...bundled])).toEqual([]);
    expect(pendingMigrations(bundled, [])).toEqual(bundled);
    expect(pendingMigrations(bundled, ["20260104000000", "20260101000000", "20260102000000"])).toEqual(["20260103000000"]);
    expect(pendingMigrations(bundled, ["20260102000000", "20260102000000"])).toEqual(["20260101000000", "20260103000000", "20260104000000"]);
    // Versions applied but not bundled (a newer app is not this one's business) are not pending.
    expect(pendingMigrations(bundled, [...bundled, "20270101000000"])).toEqual([]);
    // Exact match: a prefix or a padded version is a different version.
    expect(pendingMigrations(["20260101000000"], ["2026010100000"])).toEqual(["20260101000000"]);
    expect(pendingMigrations(["20260101000000"], ["20260101000000 "])).toEqual(["20260101000000"]);
  });
});
