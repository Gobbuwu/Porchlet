"use server";

import { createHash } from "node:crypto";
import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { RULES, takeLimits } from "@/lib/auth/rate-limit";
import { redirectWithAnswer, field } from "@/lib/form-answer";
import { authConfigMatches, authPatchBody, parseSmtp } from "@/lib/setup/auth-config";
import { answerQuery, type Answer, type Refusal, STEPS, type SetupForm, type Step } from "@/lib/setup/answers";
import { BUNDLED_MIGRATIONS, managementBaseUrl, pendingMigrations, projectRef } from "@/lib/setup";
import { securityLog } from "@/lib/security-log";
import { anonClient, setupLocked } from "@/lib/setup/lock";
import { checkToken, getAuthConfig, isPermissionDenied, type Management, patchAuthConfig, runQuery } from "@/lib/setup/management";
import { serverValues } from "@/lib/setup/server-values";
import { visitorIp } from "@/lib/visitor-ip";

// The setup wizard's three Server Actions (ADR 0056, spec #147). Each is a plain form post (ADR
// 0018) answered by a redirect to /setup (answers.ts). Every one runs the same gate first, in this
// order, so a refusal has one cause: the lock (404), the server's own values, rule `setup`, the
// project ref, the form's own fields (Configure's SMTP), the token, the migrations. Only then does it
// change anything. The token and the SMTP password live in this call's variables and in the
// requests to Supabase; they are never logged, stored, put in a cookie or sent back.

const TOKEN_MAX = 4096;
const EMAIL_MAX = 254;

function refuse(form: SetupForm, error: Refusal, pending?: string[]): never {
  securityLog("setup", "failure", { reason: error, action: form });
  const answer: Answer = { form, error, ...(pending ? { pending } : {}) };
  redirect(`/setup?${answerQuery(answer)}`);
}

type Gate = { m: Management; siteUrl: string; keyHash: string };

async function gate(form: SetupForm, formData: FormData, smtpFirst: boolean): Promise<Gate & { smtp: ReturnType<typeof parseSmtp> }> {
  const supabase = await anonClient();
  if (await setupLocked(supabase)) {
    securityLog("setup", "failure", { reason: "setup-locked", action: form });
    notFound();
  }

  const values = serverValues(process.env);
  if ("error" in values) refuse(form, values.error);

  // Rule `setup` (decision 7). On a fresh instance no key hash is stored yet, so the limiter answers
  // "key refused": while setup is unlocked the wizard goes on without the limit (amended ADR 0056).
  const limit = await takeLimits(supabase, await visitorIp(await headers()), RULES.setup);
  if (limit.status === "limited") refuse(form, "too-many-attempts");
  if (limit.status === "unavailable") {
    if (!limit.keyRefused) refuse(form, "something-went-wrong");
    console.warn("setup limit unavailable");
  }

  const ref = projectRef(process.env);
  if ("error" in ref) refuse(form, ref.error);
  const base = managementBaseUrl(process.env);
  if (base === null) {
    console.warn("setup: SUPABASE_MANAGEMENT_API_URL is not an https URL or a loopback http URL");
    refuse(form, "something-went-wrong");
  }

  const smtp = smtpFirst ? parseSmtp((name) => field(formData, name)) : null;
  if (smtpFirst && smtp === null) refuse(form, "smtp-required");

  const token = field(formData, "token").trim();
  const m: Management = { base, ref: ref.ref, token };
  if (token === "" || token.length > TOKEN_MAX || !(await checkToken(m))) refuse(form, "token-refused");

  const ledger = await runQuery(m, "migrations", "select version from supabase_migrations.schema_migrations");
  if ("error" in ledger) {
    // The call itself logged its status and error code (management.ts).
    refuse(form, isPermissionDenied(ledger.status) ? "token-permission" : "something-went-wrong");
  }
  const applied = ledger.rows.map((r) => r.version).filter((v): v is string => typeof v === "string");
  const pending = pendingMigrations(BUNDLED_MIGRATIONS, applied);
  if (pending.length > 0) refuse(form, "migrations-pending", pending);

  const keyHash = createHash("sha256").update(values.rateLimitKey).digest("hex");
  return { m, siteUrl: values.siteUrl, keyHash, smtp };
}

// After a PATCH the Management API can answer the config as it was for a moment (read lag, seen in
// the hosted run of #157), so Configure reads again a few times, briefly, before it calls the
// settings missing. Check reads once.
const REREADS = 3;
const REREAD_DELAY_MS = 400;

async function authSettingsDone(g: Gate, afterPatch: boolean): Promise<boolean> {
  for (let i = 0; ; i++) {
    if (authConfigMatches(await getAuthConfig(g.m), g.siteUrl)) return true;
    if (!afterPatch || i >= REREADS) return false;
    await new Promise((resolve) => setTimeout(resolve, REREAD_DELAY_MS));
  }
}

// What is done now, read back from Supabase and the database (US7): the same inputs give the same report.
async function report(g: Gate, afterPatch = false): Promise<Step[]> {
  const done = new Set<Step>(["token", "migrations", "server-values"]);
  if (await authSettingsDone(g, afterPatch)) done.add("auth-settings");
  const state = await runQuery(
    g.m,
    "state",
    "select exists (select 1 from private.rate_limit_key where key_hash = decode($1, 'hex')) as key_hash, exists (select 1 from private.instance where setup_completed_at is not null) as admin",
    [g.keyHash],
  );
  if (!("error" in state)) {
    if (state.rows[0]?.key_hash === true) done.add("key-hash");
    if (state.rows[0]?.admin === true) done.add("admin");
  }
  return STEPS.filter((s) => done.has(s));
}

function succeed(form: SetupForm, done: Step[]): never {
  securityLog("setup", "success", { action: form });
  redirect(`/setup?${answerQuery({ form, done })}`);
}

export async function checkAccess(formData: FormData) {
  const g = await gate("check", formData, false);
  succeed("check", await report(g));
}

export async function configureSupabase(formData: FormData) {
  const g = await gate("configure", formData, true);
  const patched = await patchAuthConfig(g.m, authPatchBody(g.siteUrl, g.smtp!));
  if (patched !== "ok") refuse("configure", patched === "denied" ? "token-permission" : "something-went-wrong");
  const stored = await runQuery(g.m, "key hash", "select private.setup_store_key_hash(decode($1, 'hex'))", [g.keyHash]);
  if ("error" in stored) {
    refuse(
      "configure",
      dbKeys(stored.error).includes("setup-locked")
        ? "setup-locked"
        : isPermissionDenied(stored.status)
          ? "token-permission"
          : "something-went-wrong",
    );
  }
  succeed("configure", await report(g, true));
}

// The keys a database error names right after "ERROR: <SQLSTATE>:" (one fixed pattern, nothing built from input).
function dbKeys(error: string): string[] {
  return [...error.matchAll(/ERROR:\s+(?:[0-9A-Z]{5}:\s+)?([a-z][a-z0-9-]*)(?=\s|$)/g)].map((m) => m[1]);
}

const CLAIM_REFUSALS = ["setup-locked", "setup-incomplete", "account-not-found", "account-ambiguous", "account-not-confirmed"] as const;

export async function claimAdmin(formData: FormData) {
  const g = await gate("claim", formData, false);
  const email = field(formData, "email").trim();
  // The Auth settings must be Porchlet's before the lock (decision 5); the database adds its own
  // setup-incomplete for a missing key hash.
  if (!authConfigMatches(await getAuthConfig(g.m), g.siteUrl)) refuse("claim", "setup-incomplete");
  const claimed = await runQuery(g.m, "claim", "select private.setup_claim_admin($1::text) as admin", [email.length > EMAIL_MAX ? "" : email]);
  if ("error" in claimed) {
    // The database's own error text starts "ERROR: <SQLSTATE>: <key>"; the key is not looked for anywhere
    // else in the message, which can quote the email that was sent.
    const keys = dbKeys(claimed.error);
    const key = CLAIM_REFUSALS.find((k) => keys.includes(k));
    refuse("claim", key ?? "something-went-wrong");
  }
  securityLog("setup", "success", { action: "claim" });
  redirectWithAnswer("/login", { notice: "setup-complete" });
}
