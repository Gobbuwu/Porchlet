// Local stack only. Seeds 1 workspace (owner = instance admin), 20 projects, one client user,
// and prints the client's session cookie header for k6 (COOKIE env). Refuses non-loopback URLs.
import { createServerClient } from "@supabase/ssr";
import { createClient } from "@supabase/supabase-js";
import { execFileSync } from "node:child_process";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
if (!/^http:\/\/(127\.0\.0\.1|localhost)[:/]/.test(url ?? "")) throw new Error("local stack only");
const admin = createClient(url, process.env.SUPABASE_SECRET_KEY, { auth: { persistSession: false } });
const email = "load-client@example.test", password = "load-test-password-1234";
const { data: u, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
if (error && !/already/.test(error.message)) throw error;
const id = u?.user?.id ?? (await admin.auth.admin.listUsers()).data.users.find((x) => x.email === email).id;
const sql = `
insert into public.workspaces (id, name, created_by) select '00000000-0000-4000-c000-000000000001','Load workspace',(select id from auth.users where email like 'e2e-admin%' order by created_at desc limit 1) on conflict do nothing;
insert into public.workspace_members (workspace_id,user_id,role) select '00000000-0000-4000-c000-000000000001',(select id from auth.users where email like 'e2e-admin%' order by created_at desc limit 1),'owner' on conflict do nothing;
insert into public.workspace_members (workspace_id,user_id,role) values ('00000000-0000-4000-c000-000000000001','${id}','client') on conflict do nothing;
insert into public.projects (workspace_id,name) select '00000000-0000-4000-c000-000000000001','p'||g from generate_series(1,20) g where not exists (select 1 from public.projects);`;
execFileSync("psql", ["postgresql://postgres:postgres@127.0.0.1:24322/postgres", "-X", "-q", "-c", sql], { stdio: "inherit" });
const jar = new Map();
const ssr = createServerClient(url, process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY, {
  cookieOptions: { name: "porchlet-auth" },
  cookies: { getAll: () => [...jar].map(([name, value]) => ({ name, value })), setAll: (c) => c.forEach(({ name, value }) => jar.set(name, value)) },
});
const r = await ssr.auth.signInWithPassword({ email, password });
if (r.error) throw r.error;
console.log([...jar].map(([k, v]) => `${k}=${v}`).join("; "));
