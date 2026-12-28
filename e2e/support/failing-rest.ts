import { createServer, request } from "node:http";
import type { AddressInfo } from "node:net";
import { supabaseEnv } from "./clients";

// A loopback server in front of the local Supabase stack that passes every call on, except reads of
// one table, which it answers as PostgREST answers a missing right (403, code 42501). So a page's
// query fails for one app server only, and the shared database is never changed (issue #265).
export type FailingRest = { url: string; stop: () => Promise<void> };

export async function startFailingRest(table: string): Promise<FailingRest> {
  const live = new URL(supabaseEnv().url);
  const server = createServer((req, res) => {
    if (new URL(req.url!, live).pathname === `/rest/v1/${table}`) {
      res.writeHead(403, { "content-type": "application/json" });
      res.end(JSON.stringify({ code: "42501", message: `permission denied for table ${table}`, details: null, hint: null }));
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
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    stop: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}
