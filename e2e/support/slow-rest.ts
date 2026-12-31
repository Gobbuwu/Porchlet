import { createServer, request } from "node:http";
import type { AddressInfo } from "node:net";
import { supabaseEnv } from "./clients";

// A loopback server in front of the local Supabase stack that answers chosen paths late, or refuses
// them as PostgREST refuses a missing right, so a test can see what a page shows while it waits
// (spec #299 D15). Only the app server pointed at it is slowed.
// `arrivals` says when each call reached it, so a test can tell calls made together from calls made in turn.
export type SlowRest = { url: string; arrivals: { path: string; at: number }[]; stop: () => Promise<void> };

export async function startSlowRest(delays: Record<string, number>, refused: string[] = []): Promise<SlowRest> {
  const live = new URL(supabaseEnv().url);
  const arrivals: SlowRest["arrivals"] = [];
  const server = createServer((req, res) => {
    const path = new URL(req.url!, live).pathname;
    arrivals.push({ path, at: performance.now() });
    const pass = () => {
      if (refused.includes(path)) {
        res.writeHead(403, { "content-type": "application/json" });
        res.end(JSON.stringify({ code: "42501", message: "permission denied", details: null, hint: null }));
        return;
      }
      const on = request(
        { host: live.hostname, port: live.port, path: req.url, method: req.method, headers: { ...req.headers, host: live.host } },
        (answer) => {
          res.writeHead(answer.statusCode ?? 502, answer.headers);
          answer.pipe(res);
        },
      );
      on.once("error", () => res.destroy());
      req.pipe(on);
    };
    setTimeout(pass, delays[path] ?? 0);
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    arrivals,
    stop: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}
