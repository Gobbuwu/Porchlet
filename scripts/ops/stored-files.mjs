#!/usr/bin/env node
// The file half of backup.sh and restore.sh (audit #268, ADR 0068): copies the objects of the private
// `deliverables` bucket to a folder and back, through the Storage API with the secret key.
//
// Usage: SUPABASE_URL=... SUPABASE_SECRET_KEY=... node scripts/ops/stored-files.mjs save|gone|restore <folder> <names.json>
//        node scripts/ops/stored-files.mjs check <folder>
//
// - save: writes each object to <folder>/<number> and index.json: name, type, size, SHA-256.
//   names.json is the list of object names to copy, read from the database. A missing one goes to
//   skipped.json.
// - gone: fails if a skipped object is in names.json, a list read after save.
// - check: every file index.json lists is there with that size and SHA-256. Contacts nobody.
// - restore: check, then uploads each object under its old name and type. One that is in names.json, the
//   objects already there, is skipped, never overwritten, so a run that stopped can be repeated.
// Object names never become file names here, so a name can't point outside the folder.
// Any failure ends it with a non-zero exit. Names go to stderr only on failure. Needs Node 22 or later.
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

const BUCKET = "deliverables";

function fail(message, code = 1) {
  console.error(`stored-files: ${message}`);
  process.exit(code);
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
  // A new-style secret key (sb_secret_...) goes in `apikey` only; a legacy service_role JWT also
  // goes in Authorization.
  return { base: url.origin, headers: { apikey: key, ...(key.startsWith("eyJ") ? { Authorization: `Bearer ${key}` } : {}) } };
}

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const objectUrl = (base, name, kind = "") =>
  `${base}/storage/v1/object/${kind}${BUCKET}/${name.split("/").map(encodeURIComponent).join("/")}`;

async function send(url, init) {
  try {
    return await fetch(url, { ...init, signal: AbortSignal.timeout(300_000) });
  } catch (error) {
    return fail(`no answer from Storage: ${error.cause?.code ?? error.message}`);
  }
}

const readNames = async (file) => JSON.parse(await readFile(file, "utf8"));

async function save(folder, names) {
  const env = readEnv();
  await mkdir(folder, { mode: 0o700 });
  const index = [];
  const skipped = [];
  for (const name of await readNames(names)) {
    const res = await send(objectUrl(env.base, name, "authenticated/"), { headers: env.headers });
    // Storage answers a missing object with 400 or 404; `gone` checks that it really was deleted.
    if (res.status === 400 || res.status === 404) {
      skipped.push(name);
      continue;
    }
    if (!res.ok) fail(`downloading ${name} answered ${res.status}`);
    const bytes = Buffer.from(await res.arrayBuffer());
    await writeFile(join(folder, String(index.length)), bytes, { mode: 0o600, flag: "wx" });
    index.push({ name, type: res.headers.get("content-type"), size: bytes.length, sha256: sha256(bytes) });
  }
  await writeFile(join(folder, "index.json"), JSON.stringify(index, null, 1), { mode: 0o600, flag: "wx" });
  await writeFile(join(folder, "skipped.json"), JSON.stringify(skipped), { mode: 0o600, flag: "wx" });
  console.log(`stored-files: saved ${index.length} files`);
}

async function gone(folder, names) {
  const there = new Set(await readNames(names));
  for (const name of await readNames(join(folder, "skipped.json"))) {
    if (there.has(name)) fail(`${name} is in Storage but could not be downloaded`);
  }
}

async function readBytes(folder, entry, i) {
  const bytes = await readFile(join(folder, String(i))).catch(() => fail(`file ${i} (${entry.name}) is missing from the backup`));
  if (bytes.length !== entry.size || sha256(bytes) !== entry.sha256) fail(`file ${i} (${entry.name}) is not what was backed up`);
  return bytes;
}

async function check(folder) {
  const index = JSON.parse(await readFile(join(folder, "index.json"), "utf8"));
  for (const [i, entry] of index.entries()) await readBytes(folder, entry, i);
  return index;
}

async function restore(folder, names) {
  const env = readEnv();
  const index = await check(folder);
  const there = new Set(await readNames(names));
  for (const [i, entry] of index.entries()) {
    if (there.has(entry.name)) continue;
    const res = await send(objectUrl(env.base, entry.name), {
      method: "POST",
      headers: { ...env.headers, "Content-Type": entry.type },
      body: await readBytes(folder, entry, i),
    });
    if (!res.ok) fail(`uploading ${entry.name} answered ${res.status}`);
  }
  console.log(`stored-files: ${index.length} files are in Storage`);
}

const actions = { save, gone, restore, check };
const [action, folder, names, ...rest] = process.argv.slice(2);
if (!Object.hasOwn(actions, action ?? "") || !folder || (action === "check") === Boolean(names) || rest.length > 0) {
  fail("usage: stored-files.mjs save|gone|restore <folder> <names.json>, or check <folder>", 2);
}
await actions[action](folder, names);
