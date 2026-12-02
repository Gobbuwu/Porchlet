#!/usr/bin/env node
// Usage: node scripts/dev/measure-aborted-store.mjs .env.local   (local stack only: it reads the
// local secret key and queries the local database with psql; M3.md section 20 has its result).
// Measures ADR 0036's I4 assumption on the local stack: a store the client aborts mid-body never
// lands later, and storage-api inserts the storage.objects row only once the bytes are stored.
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
const env = Object.fromEntries(readFileSync(process.argv[2], "utf8").split("\n").filter(l => l.includes("=")).map(l => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
const url = env.NEXT_PUBLIC_SUPABASE_URL, key = env.SUPABASE_SECRET_KEY;
const db = "postgresql://postgres:postgres@127.0.0.1:24322/postgres";
const rows = (path) => execFileSync("psql", [db, "-XAtc", `select count(*) from storage.objects where bucket_id='deliverables' and name='${path}'`]).toString().trim();
const path = `zz-measure/aborted-${Date.now()}`;
const chunk = new Uint8Array(512 * 1024).fill(1);
let sent = 0;
const ac = new AbortController();
const body = new ReadableStream({
  async pull(c) {
    if (sent < 2) { c.enqueue(chunk); sent++; return; }
    await new Promise(r => setTimeout(r, 10_000)); // stall: the rest never comes
  },
});
const started = Date.now();
const p = fetch(`${url}/storage/v1/object/deliverables/${path}`, {
  method: "POST", body, duplex: "half", signal: ac.signal,
  headers: { apikey: key, authorization: `Bearer ${key}`, "content-type": "application/zip", "content-length": String(4 * 1024 * 1024), "x-upsert": "false" },
}).then(r => `status ${r.status}`, e => `client error ${e.name}`);
await new Promise(r => setTimeout(r, 2000));
console.log(`t=2s, 1 MiB of a declared 4 MiB sent, body stalled: objects rows at path = ${rows(path)}`);
ac.abort();
console.log(`aborted: ${await p}`);
for (const s of [1, 5, 15, 30, 60]) {
  await new Promise(r => setTimeout(r, (s * 1000) - (Date.now() - started - 2000)));
  console.log(`t=abort+${s}s: objects rows at path = ${rows(path)}`);
}
const info = await fetch(`${url}/storage/v1/object/info/deliverables/${path}`, { headers: { apikey: key, authorization: `Bearer ${key}` } });
console.log(`object info after 60 s: HTTP ${info.status} ${await info.text()}`);
