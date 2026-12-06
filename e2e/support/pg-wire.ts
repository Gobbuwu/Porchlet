import { createHash, createHmac, pbkdf2Sync, randomBytes } from "node:crypto";
import net from "node:net";

// A minimal Postgres client for the tests that must run SQL on the local stack as `postgres`
// (the fake Management API, e2e/support/fake-management-api.ts, and test setup that looks behind
// the app's back). The Playwright image has no psql and the repo has no `pg` package, so this
// speaks the wire protocol: startup, SCRAM-SHA-256 (or md5 or a password in the clear), and the
// simple query protocol. Local stack only: the default URL is the stack's database port from
// supabase/config.toml and its default password.

const DEFAULT_URL = "postgresql://postgres:postgres@127.0.0.1:24322/postgres";

export type Row = Record<string, unknown>;
export type QueryResult = { rows: Row[]; command: string };

export class PgError extends Error {
  constructor(
    message: string,
    readonly code: string,
  ) {
    super(message);
  }
}

function parseUrl(url: string) {
  const u = new URL(url);
  if (!["127.0.0.1", "localhost"].includes(u.hostname)) throw new Error(`refusing: ${u.hostname} is not the local stack`);
  return {
    host: u.hostname,
    port: Number(u.port || 5432),
    user: decodeURIComponent(u.username),
    password: decodeURIComponent(u.password),
    database: u.pathname.slice(1) || "postgres",
  };
}

const cstr = (s: string) => Buffer.concat([Buffer.from(s, "utf8"), Buffer.from([0])]);

function message(type: string, body: Buffer): Buffer {
  const head = Buffer.alloc(5);
  head.write(type, 0, "latin1");
  head.writeInt32BE(body.length + 4, 1);
  return Buffer.concat([head, body]);
}

// JSON values for the column types the tests read; everything else stays the text Postgres sent.
function convert(oid: number, text: string | null): unknown {
  if (text === null) return null;
  switch (oid) {
    case 16:
      return text === "t";
    case 20:
    case 21:
    case 23:
    case 700:
    case 701:
      return Number(text);
    case 114:
    case 3802:
      return JSON.parse(text) as unknown;
    default:
      return text;
  }
}

function xor(a: Buffer, b: Buffer): Buffer {
  return Buffer.from(a.map((byte, i) => byte ^ b[i]));
}

/** Runs `sql` (one or more statements, no parameters) and returns the last result set. */
export async function query(sql: string, url = process.env.E2E_DB_URL ?? DEFAULT_URL): Promise<QueryResult> {
  const cfg = parseUrl(url);
  const socket = net.connect(cfg.port, cfg.host);
  let buffer = Buffer.alloc(0);
  const waiting: (() => void)[] = [];
  let ended: Error | null = null;
  socket.on("data", (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    waiting.splice(0).forEach((w) => w());
  });
  socket.on("error", (e) => {
    ended = e;
    waiting.splice(0).forEach((w) => w());
  });
  socket.on("close", () => {
    ended ??= new Error("the database closed the connection");
    waiting.splice(0).forEach((w) => w());
  });
  const next = async (): Promise<{ type: string; body: Buffer }> => {
    for (;;) {
      if (buffer.length >= 5) {
        const length = buffer.readInt32BE(1);
        if (buffer.length >= 1 + length) {
          const type = buffer.toString("latin1", 0, 1);
          const body = buffer.subarray(5, 1 + length);
          buffer = buffer.subarray(1 + length);
          return { type, body };
        }
      }
      if (ended) throw ended;
      await new Promise<void>((resolve) => waiting.push(resolve));
    }
  };

  try {
    await new Promise<void>((resolve, reject) => {
      socket.once("connect", resolve);
      socket.once("error", reject);
    });
    const params = Buffer.concat([cstr("user"), cstr(cfg.user), cstr("database"), cstr(cfg.database), Buffer.from([0])]);
    const startup = Buffer.alloc(8);
    startup.writeInt32BE(params.length + 8, 0);
    startup.writeInt32BE(196608, 4); // protocol 3.0
    socket.write(Buffer.concat([startup, params]));

    const columns: { name: string; oid: number }[] = [];
    let rows: Row[] = [];
    let command = "";
    let failure: PgError | null = null;
    let clientFirstBare = "";
    let nonce = "";
    let serverFirst = "";
    let sent = false;

    for (;;) {
      const { type, body } = await next();
      if (type === "R") {
        const code = body.readInt32BE(0);
        if (code === 0) continue; // AuthenticationOk
        if (code === 3) socket.write(message("p", cstr(cfg.password)));
        else if (code === 5) {
          const inner = createHash("md5").update(cfg.password + cfg.user).digest("hex");
          const outer = createHash("md5").update(Buffer.concat([Buffer.from(inner), body.subarray(4, 8)])).digest("hex");
          socket.write(message("p", cstr(`md5${outer}`)));
        } else if (code === 10) {
          nonce = randomBytes(18).toString("base64");
          clientFirstBare = `n=,r=${nonce}`;
          const first = Buffer.from(`n,,${clientFirstBare}`);
          const size = Buffer.alloc(4);
          size.writeInt32BE(first.length);
          socket.write(message("p", Buffer.concat([cstr("SCRAM-SHA-256"), size, first])));
        } else if (code === 11) {
          serverFirst = body.subarray(4).toString("utf8");
          const parts = Object.fromEntries(serverFirst.split(",").map((p) => [p[0], p.slice(2)]));
          if (!parts.r.startsWith(nonce)) throw new Error("SCRAM: the server's nonce does not extend ours");
          const salted = pbkdf2Sync(cfg.password, Buffer.from(parts.s, "base64"), Number(parts.i), 32, "sha256");
          const clientKey = createHmac("sha256", salted).update("Client Key").digest();
          const storedKey = createHash("sha256").update(clientKey).digest();
          const finalWithoutProof = `c=biws,r=${parts.r}`;
          const authMessage = `${clientFirstBare},${serverFirst},${finalWithoutProof}`;
          const signature = createHmac("sha256", storedKey).update(authMessage).digest();
          const proof = xor(clientKey, signature).toString("base64");
          socket.write(message("p", Buffer.from(`${finalWithoutProof},p=${proof}`)));
        } else if (code === 12) {
          continue; // SASL final: the server's signature, not checked on the local stack
        } else throw new Error(`unsupported authentication request ${code}`);
      } else if (type === "E") {
        const fields: Record<string, string> = {};
        for (const part of body.toString("utf8").split("\0")) if (part) fields[part[0]] = part.slice(1);
        failure = new PgError(fields.M ?? "database error", fields.C ?? "");
        if (!sent) throw failure; // a failed login
      } else if (type === "Z") {
        if (!sent) {
          sent = true;
          socket.write(message("Q", cstr(sql)));
        } else {
          if (failure) throw failure;
          return { rows, command };
        }
      } else if (type === "T") {
        columns.length = 0;
        rows = [];
        let at = 2;
        for (let i = 0; i < body.readInt16BE(0); i++) {
          const end = body.indexOf(0, at);
          const name = body.toString("utf8", at, end);
          columns.push({ name, oid: body.readInt32BE(end + 7) });
          at = end + 19;
        }
      } else if (type === "D") {
        const row: Row = {};
        let at = 2;
        for (const col of columns) {
          const size = body.readInt32BE(at);
          at += 4;
          if (size < 0) row[col.name] = null;
          else {
            row[col.name] = convert(col.oid, body.toString("utf8", at, at + size));
            at += size;
          }
        }
        rows.push(row);
      } else if (type === "C") {
        command = body.toString("utf8", 0, body.length - 1);
      }
    }
  } finally {
    socket.end(message("X", Buffer.alloc(0)));
    socket.destroy();
  }
}

/** A SQL literal for a JSON value, for statements that take values (simple queries have no `$1`). */
export function literal(value: unknown): string {
  if (value === null || value === undefined) return "null";
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return `'${text.replaceAll("'", "''")}'`;
}

/** Replaces `$1`, `$2`... with literals. Only for fixed statements: the fake Management API's. */
export function withParameters(sql: string, parameters: readonly unknown[]): string {
  return sql.replace(/\$(\d+)/g, (_, n: string) => {
    const i = Number(n) - 1;
    if (i < 0 || i >= parameters.length) throw new PgError(`there is no parameter $${n}`, "42P02");
    return literal(parameters[i]);
  });
}
