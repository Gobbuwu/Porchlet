import { spawn, type ChildProcess } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { supabaseEnv } from "./clients";

// A second copy of the built app that sees Supabase as down (issue #151, ADR 0058), started by the
// test itself so the shared local stack is never stopped. Next.js inlines NEXT_PUBLIC_* values at
// build time, so a different environment variable at `next start` changes nothing. Instead the copy
// gets its own directory with the app's `.next` build in which every occurrence of the stack's URL
// is replaced by a loopback address where nothing listens (port 1: connection refused at once),
// and runs there with that URL in its environment too. A test may give another loopback address, such
// as a server that answers some calls with an error (e2e/support/failing-rest.ts). No change to the app or its configuration.
// Needs the production build (`npm run build`, as for the rest of E2E) and `.env.local`.
const DEAD_URL = "http://127.0.0.1:1";

function replaceInTree(dir: string, from: string, to: string) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const { name } = entry;
    const path = join(dir, name);
    if (entry.isDirectory()) {
      if (name !== "cache") replaceInTree(path, from, to);
    } else if (entry.isFile() && /\.(?:js|json|html|rsc|body|txt|mjs|cjs|map)$/.test(name)) {
      const text = readFileSync(path, "utf8");
      if (text.includes(from)) writeFileSync(path, text.replaceAll(from, to));
    }
  }
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as { port: number };
      server.close(() => resolve(port));
    });
  });
}

export type UnavailableApp = { url: string; stop: () => Promise<void> };

export async function startUnavailableApp(supabaseUrl = DEAD_URL): Promise<UnavailableApp> {
  if (!existsSync(".next/BUILD_ID")) throw new Error("no production build: run npm run build first");
  const live = supabaseEnv().url;
  const dir = mkdtempSync(join(tmpdir(), "porchlet-unavailable-"));
  cpSync(".next", join(dir, ".next"), { recursive: true });
  for (const file of ["package.json", "next.config.ts", "tsconfig.json", ".env.local"]) {
    if (existsSync(file)) cpSync(file, join(dir, file));
  }
  symlinkSync(join(process.cwd(), "node_modules"), join(dir, "node_modules"), "dir");
  replaceInTree(join(dir, ".next"), live, supabaseUrl);

  const port = await freePort();
  const child: ChildProcess = spawn(
    process.execPath,
    [join(dir, "node_modules/next/dist/bin/next"), "start", "--hostname", "127.0.0.1", "--port", String(port)],
    { cwd: dir, env: { ...process.env, NEXT_PUBLIC_SUPABASE_URL: supabaseUrl }, stdio: "ignore" },
  );
  const stop = async () => {
    if (child.exitCode === null) {
      const exited = new Promise((resolve) => child.once("exit", resolve));
      child.kill("SIGTERM");
      await exited;
    }
    rmSync(dir, { recursive: true, force: true });
  };

  const url = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 30_000;
  for (;;) {
    if (child.exitCode !== null) {
      await stop();
      throw new Error("the second app server exited before it was ready");
    }
    try {
      await fetch(`${url}/favicon.ico`); // any answer means it listens
      return { url, stop };
    } catch {
      if (Date.now() > deadline) {
        await stop();
        throw new Error("the second app server did not listen within 30 s");
      }
      await new Promise((r) => setTimeout(r, 250));
    }
  }
}
