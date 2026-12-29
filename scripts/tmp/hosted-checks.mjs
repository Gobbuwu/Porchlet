// Audit's last two hosted checks (#263 AC4, #268) against two throwaway Supabase projects, made-up data only.
// node hosted.mjs source|target   (cwd: a Porchlet checkout with node_modules). State in WORK. Prints no secret.
import { spawn, spawnSync, execFileSync } from "node:child_process";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
const phase = process.argv[2], WORK = process.env.WORK ?? "/work", LOCAL = process.env.LOCAL === "1";
const REFS = { source: "qpiwibuikmnzewppopfq", target: "pbukufyownjlhfjateec", finish: "pbukufyownjlhfjateec" };
const KEY = phase === "finish" ? "target" : phase;
const ref = REFS[phase]; if (!ref) throw new Error("source or target");
const SITE = "http://localhost:3000", TOKEN = LOCAL ? "local" : readFileSync(process.env.TOKEN_FILE ?? "/token.txt", "utf8").replace(/^\uFEFF/, "").trim();
const stateFile = `${WORK}/state.json`, state = existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, "utf8")) : {};
const save = () => writeFileSync(stateFile, JSON.stringify(state), { mode: 0o600 });
let bad = 0; const secrets = new Set([TOKEN]);
const clean = (s) => { s = String(s); for (const x of secrets) if (x.length > 7) s = s.split(x).join("***"); return s; };
const say = (s) => console.log(clean(s));
const check = (what, ok, detail = "") => { if (!ok) bad++; say(`${ok ? "ok  " : "FAIL"} ${what}${ok ? "" : ` (${detail})`}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rand = (n) => randomBytes(n).toString("base64url");

let API = "https://api.supabase.com", URL_, SECRET, PUB, DB;
const mgmt = async (method, path, body) => {
  const r = await fetch(`${API}/v1/projects/${ref}${path}`, { method, headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" }, body: body && JSON.stringify(body) });
  const j = await r.json().catch(() => null);
  if (!r.ok) throw new Error(`${method} ${path.split("?")[0]}: HTTP ${r.status} ${clean(j?.message ?? "")}`);
  return j;
};
const psql = (args, input) => execFileSync("psql", [DB, "-X", "-w", "-q", "-tA", "-v", "ON_ERROR_STOP=1", ...args], { input, encoding: "utf8", maxBuffer: 1e8 });
const sql = (q) => psql(["-f", "-"], q).trim();

async function connect() {
  if (LOCAL) {
    const st = JSON.parse(execFileSync("npx", ["supabase", "status", "-o", "json"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }));
    [URL_, SECRET, PUB, DB] = [st.API_URL, st.SECRET_KEY, st.PUBLISHABLE_KEY, st.DB_URL];
    let cfg = { mailer_otp_exp: 3600 };
    const srv = createServer((q, s) => { let b = ""; q.on("data", (d) => (b += d)); q.on("end", () => {
      const j = b ? JSON.parse(b) : null; let out = {}, code = 200;
      if (q.url.endsWith("/config/auth")) { if (q.method === "PATCH") cfg = { ...cfg, ...j }; out = { ...cfg, smtp_pass: undefined }; }
      if (q.url.endsWith("/database/query")) {
        let text = j.query; (j.parameters ?? []).forEach((p, i) => (text = text.replaceAll(`$${i + 1}`, `'${String(p).replaceAll("'", "''")}'`)));
        const isSel = /private\.setup_|^select/.test(text);
        const r = spawnSync("psql", [DB, "-X", "-q", "-tA", "-v", "ON_ERROR_STOP=1", "-v", "VERBOSITY=verbose", "-c", isSel ? `with q as (${text}) select coalesce(json_agg(q), '[]') from q` : text], { encoding: "utf8" });
        if (r.status) { code = 400; out = { message: `Failed to run sql query: ${r.stderr}` }; } else out = JSON.parse(r.stdout);
      }
      s.writeHead(code, { "content-type": "application/json" }).end(JSON.stringify(out)); }); });
    await new Promise((r) => srv.listen(0, "127.0.0.1", r)); srv.unref(); API = `http://127.0.0.1:${srv.address().port}`;
  } else {
    const p = await mgmt("GET", "");
    if (!/^porchlet-tmp-[ab]$/.test(p.name)) throw new Error("not a throwaway project: stop");
    if (p.status !== "ACTIVE_HEALTHY") throw new Error(`project is ${p.status}`);
    state.pw ??= {}; if (!state.pw[KEY]) { const pw = rand(24); await mgmt("PATCH", "/database/password", { password: pw }); state.pw[KEY] = pw; save(); }
    const keys = await mgmt("GET", "/api-keys?reveal=true");
    SECRET = keys.find((k) => k.type === "secret")?.api_key; PUB = keys.find((k) => k.type === "publishable")?.api_key;
    if (!SECRET?.startsWith("sb_secret_") || /[*·]/.test(SECRET) || !PUB) throw new Error("no revealed secret or publishable key");
    const pool = await mgmt("GET", "/config/database/pooler"), row = (Array.isArray(pool) ? pool : [pool]).find((x) => (x.database_type ?? "PRIMARY") === "PRIMARY");
    URL_ = `https://${ref}.supabase.co`; DB = `postgresql://postgres.${ref}:${state.pw[KEY]}@${row.db_host}:5432/postgres?sslmode=require`; // session pooler
    secrets.add(state.pw[KEY]); secrets.add(DB);
    for (let i = 0; ; i++) { try { sql("select 1"); break; } catch (e) { if (i > 11) throw new Error("database login failed"); await sleep(10_000); } }
  }
  secrets.add(SECRET); state.rlKey ??= rand(48); secrets.add(state.rlKey); save();
}

// --- the app, by plain form posts (it works without JavaScript) ---
let app, jar = {};
async function startApp(build) {
  const env = { ...process.env, NEXT_PUBLIC_SUPABASE_URL: URL_, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: PUB, SUPABASE_SECRET_KEY: SECRET, RATE_LIMIT_KEY: state.rlKey, SITE_URL: SITE, NEXT_TELEMETRY_DISABLED: "1", ...(LOCAL ? { SUPABASE_PROJECT_REF: ref, SUPABASE_MANAGEMENT_API_URL: API } : {}) };
  delete env.TOKEN_FILE;
  if (build) { const b = spawnSync("npm", ["run", "build"], { env, encoding: "utf8" }); if (b.status) throw new Error(clean(b.stdout.slice(-1500) + b.stderr.slice(-1500))); }
  let log = ""; app = spawn("node_modules/.bin/next", ["start", "-p", "3000"], { env, detached: true }); app.stdout.on("data", (d) => (log += d)); app.stderr.on("data", (d) => (log += d)); app.log = () => clean(log);
  for (let i = 0; ; i++) { try { if ((await fetch(`${SITE}/api/health`)).status === 200) return; } catch {} if (i > 60) throw new Error("app did not start: " + app.log().slice(-800)); await sleep(1000); }
}
const unesc = (s) => s.replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
async function go(path, init = {}) {
  let url = new URL(path, SITE).href;
  for (let i = 0; i < 8; i++) {
    const r = await fetch(url, { ...init, redirect: "manual", headers: { cookie: Object.entries(jar).map(([k, v]) => `${k}=${v}`).join("; "), origin: SITE, connection: "close", ...init.headers } });
    for (const c of r.headers.getSetCookie()) { const [kv] = c.split(";"), k = kv.slice(0, kv.indexOf("=")), v = kv.slice(kv.indexOf("=") + 1); if (/max-age=0/i.test(c) || !v) delete jar[k]; else jar[k] = v; }
    if (r.status < 300 || r.status > 399) return { url, status: r.status, headers: r.headers, bytes: Buffer.from(await r.arrayBuffer()) };
    url = new URL(r.headers.get("location"), url).href; init = {};
  }
  throw new Error("too many redirects");
}
async function post(path, button, fields) {
  const page = await go(path), html = page.bytes.toString();
  const form = [...html.matchAll(/<form[\s\S]*?<\/form>/g)].map((m) => m[0]).find((f) => f.includes(`>${button}</button>`));
  if (!form) throw new Error(`${path} (${page.status}, ${page.url}) has no form "${button}"`);
  const fd = new FormData();
  for (const [tag] of form.matchAll(/<input[^>]*type="hidden"[^>]*>/g)) fd.append(unesc(/name="([^"]*)"/.exec(tag)[1]), unesc(/value="([^"]*)"/.exec(tag)?.[1] ?? ""));
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  const out = await go(page.url, { method: "POST", body: fd });
  return { ...out, html: out.bytes.toString() };
}
const wizard = async (button, fields = {}) => {
  sql("delete from private.rate_limit_hits"); // ten posts in ten minutes are allowed; this check needs more
  const r = await post("/setup", button, { token: TOKEN, ...fields });
  const steps = Object.fromEntries([...r.html.matchAll(/<[^>]*data-step="([^"]+)"[^>]*>/g)].map((m) => [m[1], /data-state="([^"]+)"/.exec(m[0])?.[1]]));
  return { ...r, steps, refusal: /data-refusal="([^"]+)"/.exec(r.html)?.[1] };
};
const SMTP = { smtp_host: "smtp.example.invalid", smtp_port: "587", smtp_user: "nobody", smtp_pass: rand(12), smtp_admin_email: "no-reply@example.invalid", smtp_sender_name: "Porchlet" };
// field: [Porchlet's value, a value Check must refuse]
const SEVEN = { mailer_secure_email_change_enabled: [true, false], mailer_otp_exp: [600, 3600], external_anonymous_users_enabled: [false, true], security_manual_linking_enabled: [false, true], jwt_exp: [3600, 7200], refresh_token_rotation_enabled: [true, false], security_refresh_token_reuse_interval: [10, 20] };
const OTHERS = ["password_min_length", "security_update_password_require_current_password", "rate_limit_token_refresh", "rate_limit_email_sent", "mailer_autoconfirm", "external_email_enabled", "mfa_totp_enroll_enabled", "mfa_totp_verify_enabled", "site_url", "uri_allow_list"];
const pick = (c) => Object.fromEntries([...Object.keys(SEVEN), ...OTHERS].map((k) => [k, c[k] ?? null]));
async function settle(want) { let c; for (let i = 0; i < 20; i++) { c = await mgmt("GET", "/config/auth"); if (Object.entries(want).every(([k, v]) => c[k] === v)) return c; await sleep(1500); } return c; }
async function configure() {
  const r = await wizard("Configure Supabase", SMTP);
  check("Configure reports auth settings and key hash done", r.steps["auth-settings"] === "done" && r.steps["key-hash"] === "done", JSON.stringify([r.refusal, r.steps]));
  const want = Object.fromEntries(Object.entries(SEVEN).map(([k, v]) => [k, v[0]])), c = await settle(want);
  for (const k in want) check(`Supabase has ${k} = ${want[k]}`, c[k] === want[k], c[k]);
  say("after Configure: " + JSON.stringify(pick(c)));
}
function migrate() {
  const r = spawnSync("npx", ["supabase", "db", "push", `--remote=${DB}`, "--yes"], { encoding: "utf8", env: { ...process.env, DO_NOT_TRACK: "1" } });
  const n = sql("select count(*) from supabase_migrations.schema_migrations"), files = execFileSync("sh", ["-c", "ls supabase/migrations/*.sql | wc -l"], { encoding: "utf8" }).trim();
  check(`all ${files} migrations applied`, n === files, `${n}; ${clean(r.stderr.slice(-600))}`);
}

// --- data ---
const auth = async (path, body, bearer) => { const r = await fetch(`${URL_}/auth/v1${path}`, { method: "POST", headers: { apikey: bearer ? PUB : SECRET, "content-type": "application/json", ...(bearer ? { authorization: `Bearer ${bearer}` } : {}) }, body: JSON.stringify(body) }); return { status: r.status, body: await r.json().catch(() => ({})) }; };
const b32 = (t) => { let v = 0n, n = 0; const o = []; let acc = 0, bits = 0; for (const ch of t) { acc = (acc << 5) | "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".indexOf(ch); bits += 5; if (bits >= 8) { o.push((acc >> (bits - 8)) & 255); bits -= 8; acc &= (1 << bits) - 1; } } return Buffer.from(o); };
const totp = (secret, t = Date.now()) => { const c = Buffer.alloc(8); c.writeBigUInt64BE(BigInt(Math.floor(t / 30000))); const h = createHmac("sha1", b32(secret)).update(c).digest(), o = h[19] & 15; return String((h.readUInt32BE(o) & 0x7fffffff) % 1e6).padStart(6, "0"); };
const freshStep = () => sleep(30_000 - (Date.now() % 30_000) + 1000); // a code works once
const snapshot = () => { const q = sql("select format('%I.%I', schemaname, tablename) from pg_tables where schemaname in ('public','private') and tablename <> 'rate_limit_hits' order by 1").split("\n").concat("auth.users", "auth.identities", "auth.mfa_factors"); return q.map((t) => `== ${t}\n${sql(`select to_jsonb(t) from ${t} t order by to_jsonb(t)::text`)}`).join("\n"); };
const ID = { ws: "00000000-0000-4000-a000-000000268002", proj: "00000000-0000-4000-a000-000000268003", a: "00000000-0000-4000-a000-000000268004", b: "00000000-0000-4000-a000-000000268005" };
const BODY = { a: Buffer.concat([Buffer.from("%PDF-1.4 hosted restore a\n"), randomSeed(200_000)]), b: Buffer.from('plain, "text" b\n') };
function randomSeed(n) { let h = createHash("sha256").update("268").digest(), o = []; while (o.length * 32 < n) { o.push(h); h = createHash("sha256").update(h).digest(); } return Buffer.concat(o); }
const EMAIL = { owner: "owner@example.test", client: "client@example.test" };
async function seed() {
  state.pass = rand(18); secrets.add(state.pass); const ids = {};
  for (const w of ["owner", "client"]) { const r = await auth("/admin/users", { email: EMAIL[w], password: state.pass, email_confirm: true }); ids[w] = r.body.id; check(`${w} account made`, !!r.body.id, r.status); }
  const claim = await wizard("Make this account the admin", { email: EMAIL.owner });
  check("Claim ends on the sign-in page", new URL(claim.url).pathname === "/login" && claim.html.includes("Setup is complete"), `${claim.url} ${claim.refusal}`);
  check("/setup answers 404 after Claim", (await go("/setup")).status === 404);
  // A real authenticator, made by the project's own Supabase Auth.
  const s = (await auth("/token?grant_type=password", { email: EMAIL.owner, password: state.pass })).body.access_token;
  const rec = await fetch(`${URL_}/rest/v1/rpc/record_identity_check`, { method: "POST", headers: { apikey: PUB, authorization: `Bearer ${s}`, "content-type": "application/json" }, body: JSON.stringify({ p_key: state.rlKey }) });
  check("the server's identity check is recorded", (await rec.json()) === true, rec.status);
  const f = await auth("/factors", { factor_type: "totp", friendly_name: "phone" }, s); state.totp = f.body.totp?.secret; check("authenticator enrolled", !!state.totp, f.status); secrets.add(state.totp ?? "");
  const ch = await auth(`/factors/${f.body.id}/challenge`, {}, s), v = await auth(`/factors/${f.body.id}/verify`, { challenge_id: ch.body.id, code: totp(state.totp) }, s); check("authenticator confirmed", v.status === 200, v.status);
  const refused = await auth("/factors", { factor_type: "totp", friendly_name: "second" }, v.body.access_token); check("a second one without a recorded check is refused", refused.status >= 400, refused.status);
  say(`authenticator secret stored encrypted by this project: ${sql(`select secret <> '${state.totp}' from auth.mfa_factors`) === "t"}`);
  sql(`update public.profiles set display_name = 'O''Brien, "Bo"' where id = '${ids.owner}';
insert into public.workspaces (id, name, created_by) values ('${ID.ws}', 'Ünï, "quoted" \\N', '${ids.owner}');
insert into public.workspace_members (workspace_id, user_id, role) values ('${ID.ws}', '${ids.owner}', 'owner'), ('${ID.ws}', '${ids.client}', 'client');
insert into public.projects (id, workspace_id, name) values ('${ID.proj}', '${ID.ws}', 'NULL');
insert into public.files (id, workspace_id, project_id, kind, name, content_type, size_bytes, state, uploaded_by) values
 ('${ID.a}', '${ID.ws}', '${ID.proj}', 'deliverable', 'a.pdf', 'application/pdf', ${BODY.a.length}, 'stored', '${ids.owner}'), ('${ID.b}', '${ID.ws}', '${ID.proj}', 'deliverable', 'b, "b".txt', 'text/plain', ${BODY.b.length}, 'stored', '${ids.owner}');
insert into public.approvals (file_id, client_id, decision, comment) values ('${ID.a}', '${ids.client}', 'changes_requested', E'line one\\n\\\\.\\nline "two", and three');
insert into private.file_uploads (user_id) select '${ids.owner}' from generate_series(1, 3);`);
  for (const [k, type] of [["a", "application/pdf"], ["b", "text/plain"]]) { const r = await fetch(`${URL_}/storage/v1/object/deliverables/${ID.ws}/${ID.proj}/${ID[k]}`, { method: "POST", headers: { apikey: SECRET, "content-type": type }, body: BODY[k] }); check(`file ${k} stored`, r.status === 200, r.status); }
  save();
}
async function useApp(label) {
  jar = {}; sql("delete from private.rate_limit_hits");
  await freshStep();
  const r1 = await post("/login", "Log in", { email: EMAIL.owner, password: state.pass });
  check(`${label}: the password leads to the code page`, new URL(r1.url).pathname === "/mfa", r1.url);
  const r2 = await post("/mfa", "Verify", { code: totp(state.totp) });
  check(`${label}: the authenticator's code signs in`, new URL(r2.url).pathname.startsWith("/w"), r2.url);
  const page = await go(`/w/${ID.ws}/p/${ID.proj}`); check(`${label}: the project page lists the file`, page.bytes.includes("a.pdf"), `${page.status} ${page.url}`);
  for (const k of ["a", "b"]) { const d = await go(`/files/${ID[k]}`); check(`${label}: file ${k} downloads with the same bytes`, d.status === 200 && d.bytes.equals(BODY[k]), d.status); }
}
const ops = (script, dir) => { const r = spawnSync(`scripts/ops/${script}`, [dir], { encoding: "utf8", env: { ...process.env, DATABASE_URL: DB, SUPABASE_URL: URL_, SUPABASE_SECRET_KEY: SECRET } }); const out = r.stdout + r.stderr; return { code: r.status, out: clean(out), leak: [SECRET, state.totp, state.pw?.[KEY]].some((x) => x && out.includes(x)) }; };

try {
  await connect(); say(`== ${phase} ${LOCAL ? "local" : ref}, Porchlet ${execFileSync("git", ["describe", "--tags"], { encoding: "utf8" }).trim()}, database ${sql("show server_version")}, ${execFileSync("psql", ["--version"], { encoding: "utf8" }).trim()}`);
  say("Auth settings before Configure: " + JSON.stringify(pick(await mgmt("GET", "/config/auth"))));
  if (!LOCAL && phase !== "finish") migrate();
  await startApp(process.env.NO_BUILD !== "1");
  if (phase !== "finish") {
  const before = await wizard("Check access");
  check("Check before Configure: token, migrations and server values done", ["token", "migrations", "server-values"].every((s) => before.steps[s] === "done"), JSON.stringify([before.refusal, before.steps]));
  check("Check before Configure: auth settings missing", before.steps["auth-settings"] === "missing", JSON.stringify(before.steps));
  await configure();
  }
  if (phase === "source") {
    for (const [k, [right, wrong]] of Object.entries(SEVEN)) {
      let note = ""; try { await mgmt("PATCH", "/config/auth", { [k]: wrong }); } catch (e) { note = e.message; }
      const c = await settle({ [k]: wrong });
      if (c[k] !== wrong) { check(`${k} could be set to ${wrong} for the test`, false, note || c[k]); continue; }
      const r = await wizard("Check access"); check(`Check reports auth settings missing when ${k} = ${wrong}`, r.steps["auth-settings"] === "missing", JSON.stringify(r.steps));
      await mgmt("PATCH", "/config/auth", { [k]: right }); await settle({ [k]: right });
    }
    const again = await wizard("Check access"); check("Check after putting them back: auth settings done", again.steps["auth-settings"] === "done", JSON.stringify(again.steps));
    await seed(); await useApp("before backup");
    rmSync(`${WORK}/backup`, { recursive: true, force: true });
    const snap = snapshot(), b = ops("backup.sh", `${WORK}/backup`);
    check("backup.sh exits 0", b.code === 0, b.out); check("and prints no secret", !b.leak); check("the backup changed nothing", snapshot() === snap);
    writeFileSync(`${WORK}/before.txt`, snap, { mode: 0o600 });
    const no = ops("restore.sh", `${WORK}/backup`); check("restore.sh refuses the project in use and changes nothing", no.code !== 0 && snapshot() === snap, no.out);
  } else {
    for (const s of [state.pass, state.totp]) secrets.add(s);
    if (phase === "target") {
    const r = ops("restore.sh", `${WORK}/backup`); check("restore.sh exits 0", r.code === 0, r.out); check("and prints no secret", !r.leak);
    const now = snapshot(), was = readFileSync(`${WORK}/before.txt`, "utf8"), A = was.split("\n"), B = now.split("\n");
    check("every row came back as it was", now === was, `${A.filter((l) => !B.includes(l)).length} lines differ in ${[...new Set(A.map((l, i) => (B.includes(l) ? "" : A.slice(0, i).findLast((x) => x.startsWith("== ")))).filter(Boolean))]}`);
    check("nobody is signed in", sql("select count(*) from auth.sessions") === "0");
    }
    check("/setup is locked", (await go("/setup")).status === 404);
    await useApp("after restore");
    const id = sql(`select id from auth.users where email = '${EMAIL.owner}'`); sql(`insert into private.file_uploads (user_id) values ('${id}')`); check("new rows don't collide with restored ones", true);
    const again = ops("restore.sh", `${WORK}/backup`); check("restore.sh refuses to run again on the restored project", again.code !== 0, again.out);
  }
} catch (e) { bad++; say(`FAIL stopped: ${e.message} ${e.cause?.code ?? ""}`); if (app) say(app.log().slice(-1500)); }
if (app) try { process.kill(-app.pid); } catch {}
say(bad ? `${bad} FAILED` : "ALL PASSED"); process.exit(bad ? 1 : 0);
