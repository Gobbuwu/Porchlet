import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { PgError, query, withParameters } from "./pg-wire";

// A fake of the Supabase Management API (spec #147 T3, ADR 0056), on loopback, for the setup
// wizard's E2E tests. The app under test reaches it through SUPABASE_MANAGEMENT_API_URL (a loopback
// http URL is allowed, D2) and SUPABASE_PROJECT_REF. It implements:
//   GET   /v1/projects/{ref}               200 project, or 403 when the ref is foreign
//   GET   /v1/projects/{ref}/config/auth   200 the stored auth config (smtp_pass is never returned)
//   PATCH /v1/projects/{ref}/config/auth   200, merges the body into the stored config
//   POST  /v1/projects/{ref}/database/query  body {query, parameters}: runs the SQL on the local
//         database as postgres and answers 201 with the rows as a JSON array; an SQL error answers
//         400 {"message": "Failed to run sql query: ERROR: <code>: <message>"}
// It accepts exactly one bearer token (else 401) and records every request for assertions.
// Unverified against the real API: the 201 on the query endpoint, the error body's shape, and that
// config/auth never returns smtp_pass. The app should accept any 2xx and look for an error key
// inside the message.

export type Recorded = {
  method: string;
  path: string;
  body: unknown;
  // Whether the Authorization header carried the accepted token. The token itself is not kept.
  authorized: boolean;
};

export class FakeManagementApi {
  readonly requests: Recorded[] = [];
  private config: Record<string, unknown> = { site_url: "http://localhost:3000", mailer_autoconfirm: false };
  private foreign = false;
  private server: Server | null = null;

  constructor(
    readonly token: string,
    readonly ref: string,
  ) {}

  /** The base URL to give the app as SUPABASE_MANAGEMENT_API_URL. */
  get url(): string {
    return `http://127.0.0.1:${(this.server!.address() as AddressInfo).port}`;
  }

  /** Reports every project as one the token can't reach (a token for another project). */
  setForeign(foreign: boolean) {
    this.foreign = foreign;
  }

  /** Forgets the recorded requests and the stored auth config. */
  reset() {
    this.requests.length = 0;
    this.config = { site_url: "http://localhost:3000", mailer_autoconfirm: false };
    this.foreign = false;
  }

  /** The recorded requests with this method whose path ends with `suffix`. */
  where(method: string, suffix: string): Recorded[] {
    return this.requests.filter((r) => r.method === method && r.path.endsWith(suffix));
  }

  /** The auth config as the fake holds it, smtp_pass included (for assertions). */
  get storedConfig(): Record<string, unknown> {
    return structuredClone(this.config);
  }

  async start(): Promise<this> {
    this.server = createServer((req, res) => {
      void this.handle(req).then(
        ([status, body]) => {
          res.writeHead(status, { "content-type": "application/json" });
          res.end(JSON.stringify(body));
        },
        () => {
          res.writeHead(500, { "content-type": "application/json" });
          res.end(JSON.stringify({ message: "fake failed" }));
        },
      );
    });
    await new Promise<void>((resolve) => this.server!.listen(0, "127.0.0.1", resolve));
    return this;
  }

  async stop() {
    const server = this.server;
    this.server = null;
    if (server) await new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections(); });
  }

  private async handle(req: IncomingMessage): Promise<[number, unknown]> {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const raw = Buffer.concat(chunks).toString("utf8");
    let body: unknown = undefined;
    if (raw) {
      try {
        body = JSON.parse(raw);
      } catch {
        body = raw;
      }
    }
    const path = new URL(req.url ?? "/", "http://fake.invalid").pathname;
    const method = req.method ?? "GET";
    const authorized = req.headers.authorization === `Bearer ${this.token}`;
    this.requests.push({ method, path, body, authorized });
    if (!authorized) return [401, { message: "Unauthorized" }];

    const match = /^\/v1\/projects\/([^/]+)(\/.*)?$/.exec(path);
    if (!match) return [404, { message: "Not found" }];
    const [, ref, rest = ""] = match;
    if (this.foreign || ref !== this.ref) return [403, { message: "Forbidden resource" }];

    if (rest === "" && method === "GET") return [200, { id: ref, ref, name: "porchlet-e2e", status: "ACTIVE_HEALTHY" }];
    if (rest === "/config/auth" && method === "GET") return [200, this.publicConfig()];
    if (rest === "/config/auth" && method === "PATCH") {
      if (typeof body !== "object" || body === null || Array.isArray(body)) return [400, { message: "Bad body" }];
      this.config = { ...this.config, ...(body as Record<string, unknown>) };
      return [200, this.publicConfig()];
    }
    if (rest === "/database/query" && method === "POST") {
      const b = body as { query?: unknown; parameters?: unknown } | undefined;
      if (typeof b?.query !== "string") return [400, { message: "query is required" }];
      const parameters = Array.isArray(b.parameters) ? (b.parameters as unknown[]) : [];
      try {
        const result = await query(withParameters(b.query, parameters));
        return [201, result.rows];
      } catch (e) {
        const err = e as PgError;
        return [400, { message: `Failed to run sql query: ERROR: ${err.code}: ${err.message}` }];
      }
    }
    return [404, { message: "Not found" }];
  }

  private publicConfig() {
    const { smtp_pass: _omitted, ...rest } = this.config;
    void _omitted;
    return rest;
  }
}
