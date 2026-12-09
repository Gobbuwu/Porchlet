#!/usr/bin/env node
// Lists, and with --delete removes, the stored objects that no `files` row points to (issue #152,
// spec #147 D9, ADR 0057, ADR 0036 invariant I4): bytes in the private `deliverables` bucket that
// nobody can read and no quota counts.
//
// Usage: SUPABASE_URL=... SUPABASE_SECRET_KEY=... node scripts/ops/orphan-objects.mjs [--delete] [--min-age-hours N]
//
// Run by the operator, from their own shell: the secret key is read from the environment and goes
// nowhere but the Supabase URL below. No part of the app calls this (ADR 0005 is unchanged).
// - A candidate is an object in `deliverables` created more than N hours ago (default 24, at least 1)
//   whose name equals no `files.object_path`, whatever the row's state. An object younger than the
//   limit is never a candidate, nor is one with a row.
// - Assumes the app is the only writer to the bucket, and that every object it writes has a `files`
//   row at its name (ADR 0036): a feature that stores objects in `deliverables` another way must
//   change this script first.
// - Without --delete nothing is removed. With it, each candidate is removed through the Storage API
//   (a SQL delete on storage.objects is refused, and would leave the bytes behind).
// - Stdout holds only the object names, one per line (those listed, or those removed); notes and
//   errors go to stderr. Exit 0 on success. Bad input, or any answer it can't read while listing
//   or looking up rows, exits non-zero before anything is removed: the candidate list is complete
//   and checked against `files` first. Once removing starts, a failed removal is reported on
//   stderr, the rest are still tried, and the exit is non-zero.
// Needs Node 22 or later (global fetch).

const BUCKET = "deliverables";
const PAGE = 1000; // objects per Storage list call
const BATCH = 50; // object names per `files` lookup (keeps the URL short)

function fail(message, code = 1) {
  console.error(`orphan-objects: ${message}`);
  process.exit(code);
}

function parseArgs(argv) {
  const opts = { remove: false, minAgeHours: 24 };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--delete") opts.remove = true;
    else if (arg === "--min-age-hours") {
      const value = argv[++i];
      // A plain number (digits and one optional point); at least 1 hour, so an upload still in
      // flight is never a candidate.
      if (value === undefined || !/^\d+(\.\d+)?$/.test(value) || Number(value) < 1) {
        fail("--min-age-hours needs a number of hours, 1 or more", 2);
      }
      opts.minAgeHours = Number(value);
    } else fail(`unknown argument ${JSON.stringify(arg)} (use --delete, --min-age-hours N)`, 2);
  }
  return opts;
}

function readEnv() {
  const key = process.env.SUPABASE_SECRET_KEY;
  if (!key) fail("SUPABASE_SECRET_KEY is not set", 2);
  let url;
  try {
    url = new URL(process.env.SUPABASE_URL ?? "");
  } catch {
    fail("SUPABASE_URL is not set or not a URL", 2);
  }
  // The secret key goes to this URL: https, or plain http to this machine only.
  const loopback = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) {
    fail("SUPABASE_URL must be https (http only for localhost)", 2);
  }
  return { base: url.origin, key };
}

const opts = parseArgs(process.argv.slice(2));
const { base, key } = readEnv();
// A new-style secret key (sb_secret_...) goes in `apikey` only; a legacy service_role JWT also
// goes in Authorization.
const headers = { apikey: key, ...(key.startsWith("eyJ") ? { Authorization: `Bearer ${key}` } : {}) };

// One request. Returns { status, text }, or { error } when there was no answer.
async function request(method, path, body) {
  try {
    const res = await fetch(base + path, {
      method,
      headers: { ...headers, ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(30_000),
    });
    return { status: res.status, text: await res.text() };
  } catch (error) {
    return { error: error.cause?.code ?? error.message };
  }
}

// A read the run can't go on without: any failure, or an answer that isn't JSON, ends it.
async function call(method, path, body) {
  const where = `${method} ${path.split("?")[0]}`;
  const res = await request(method, path, body);
  if (res.error) fail(`${where} failed: ${res.error}`);
  if (res.status < 200 || res.status > 299) fail(`${where} answered ${res.status}`);
  try {
    return JSON.parse(res.text);
  } catch {
    return fail(`${where} answered something that is not JSON`);
  }
}

// Every object of the bucket, folders walked (the app writes <workspace>/<project>/<file id>).
async function listObjects() {
  const objects = [];
  const folders = [""];
  while (folders.length > 0) {
    const prefix = folders.pop();
    for (let offset = 0; ; offset += PAGE) {
      const page = await call("POST", `/storage/v1/object/list/${BUCKET}`, {
        prefix,
        limit: PAGE,
        offset,
        sortBy: { column: "name", order: "asc" },
      });
      if (!Array.isArray(page)) fail("the Storage list answer is not a list");
      for (const entry of page) {
        const name = prefix + entry.name;
        // A folder has no id; an object does.
        if (entry.id === null || entry.id === undefined) folders.push(`${name}/`);
        // The dashboard's placeholder for an empty folder: no row, and not the app's.
        else if (entry.name === ".emptyFolderPlaceholder") continue;
        else objects.push({ name, createdAt: Date.parse(entry.created_at) });
      }
      if (page.length < PAGE) break;
    }
  }
  return objects;
}

// The names among `names` that some `files` row points to, in any state. The secret key bypasses
// RLS, so this sees every row; it reads only the object_path column.
async function namedByRows(names) {
  const named = new Set();
  for (let i = 0; i < names.length; i += BATCH) {
    const quoted = names.slice(i, i + BATCH).map((n) => `"${n.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`);
    const rows = await call("GET", `/rest/v1/files?select=object_path&object_path=in.(${encodeURIComponent(quoted.join(","))})`);
    if (!Array.isArray(rows)) fail("the files answer is not a list");
    for (const row of rows) named.add(row.object_path);
  }
  return named;
}

const cutoff = Date.now() - opts.minAgeHours * 3_600_000;
const listed = await listObjects();
// An object whose age can't be read is never silently left out of the report.
const unreadable = listed.filter((o) => !Number.isFinite(o.createdAt));
if (unreadable.length > 0) fail(`${unreadable.length} object(s) have no readable created_at (first: ${unreadable[0].name}); nothing removed`);
const old = listed.filter((o) => o.createdAt < cutoff).map((o) => o.name);
const named = await namedByRows(old);
const orphans = old.filter((name) => !named.has(name));

if (!opts.remove) {
  for (const name of orphans) console.log(name);
  console.error(`orphan-objects: ${orphans.length} object(s) with no row, older than ${opts.minAgeHours} h; nothing removed (add --delete)`);
} else {
  // From here on one failure doesn't stop the rest: each object is removed or reported. An object
  // that is already gone (404) counts as removed by someone else, and isn't printed.
  const failed = [];
  let removed = 0;
  for (const name of orphans) {
    const path = name.split("/").map(encodeURIComponent).join("/");
    const res = await request("DELETE", `/storage/v1/object/${BUCKET}/${path}`);
    if (res.status === 404) continue;
    if (res.error || res.status < 200 || res.status > 299) {
      failed.push(name);
      console.error(`orphan-objects: could not remove ${name}: ${res.error ?? `status ${res.status}`}`);
      continue;
    }
    removed++;
    console.log(name);
  }
  console.error(`orphan-objects: removed ${removed} object(s), ${failed.length} failed`);
  if (failed.length > 0) process.exit(1);
}
