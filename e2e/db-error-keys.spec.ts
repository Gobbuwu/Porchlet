import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { MESSAGES } from "../src/lib/auth/messages";
import { CHECK_ERRORS, DB_ERROR_KEYS, dbErrorCode } from "../src/lib/db-errors";

// Every key a database function raises has a message (issue #69, ADR 0042), with no browser or
// server. The keys are read from the migrations themselves, so a new `raise` with no message in
// src/lib/db-errors.ts fails here, not in front of a user as "Something went wrong".

const MIGRATIONS = join(__dirname, "..", "supabase", "migrations");

// Raises that are internal checks, not answers to a user: their text has spaces and a format
// argument, so it is never a key. A new one must be added here on purpose.
const INTERNAL = new Set([
  "rate_limit_take needs read committed, not %",
  "create_invitation needs read committed, not %",
  // Stops the files migration over a bucket it didn't make (ADR 0036 decision 1); the app never sees it.
  "deliverables bucket exists with other settings (ADR 0036)",
  // Issue #61: add_file's counts need read committed, and the type-list migration stops over a
  // bucket whose settings it didn't expect.
  "add_file needs read committed, not %",
  "deliverables bucket has other settings than ADR 0034 and 0036 set",
  // Issue #114 (ADR 0051): resend_invitation counts the hourly sends, so it needs read committed too.
  "resend_invitation needs read committed, not %",
]);

const KEY = /^[a-z][a-z0-9_]*$/;

// The keys of the private setup functions (ADR 0056, issue #148, fixed by their locked pgTAP test):
// hyphenated, raised only by supabase/migrations/20261207000000_setup_wizard.sql. No API role can
// execute those functions, so PostgREST never carries them to a form; the setup wizard reads them
// from the Management API's answer to its query and shows its own refusal texts
// (src/lib/setup/answers.ts), so they have no entry in DB_ERROR_KEYS.
const SETUP_FILE = "20261207000000_setup_wizard.sql";
const SETUP_KEYS = new Set(["setup-locked", "setup-incomplete", "invalid-key-hash", "account-not-found", "account-ambiguous", "account-not-confirmed"]);

type Raise = { file: string; key: string; errcode: string };

// SQL with its comments removed, so a `raise` in a comment is neither read nor counted.
function code(sql: string): string {
  return sql.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/--[^\n]*/g, " ");
}

function raises(): { found: Raise[]; statements: number; words: number } {
  const found: Raise[] = [];
  let statements = 0;
  let words = 0;
  const files = readdirSync(MIGRATIONS).filter((name) => name.endsWith(".sql"));
  expect(files.length, "migrations found").toBeGreaterThan(0);
  for (const file of files) {
    const raw = readFileSync(join(MIGRATIONS, file), "utf8");
    // Counted on the raw file, independently of code(): every `raise` word outside a whole-line
    // comment. So a stripper that eats code (a `--` inside a string, say) makes the counts differ,
    // and a `raise` in a trailing comment fails closed rather than slipping by.
    for (const line of raw.split("\n")) if (!/^\s*--/.test(line)) words += (line.match(/\braise\b/gi) ?? []).length;
    const sql = code(raw);
    for (const [statement] of sql.matchAll(/\braise\b[^;]*;/gi)) {
      statements += 1;
      // Not errors, or a re-raise of the error being handled: nothing new reaches the app.
      if (/^raise\s*;$/i.test(statement) || /^raise\s+(notice|warning|info|debug|log)\b/i.test(statement)) continue;
      const literal = /^raise\s+(?:exception\s+)?'((?:[^']|'')*)'/i.exec(statement);
      expect(literal, `${file}: a raise this spec can't read: ${statement}`).not.toBeNull();
      const text = literal![1];
      if (INTERNAL.has(text)) continue;
      if (SETUP_KEYS.has(text)) {
        expect(file, `${text} is a setup key: only ${SETUP_FILE} may raise it`).toBe(SETUP_FILE);
        expect(/\berrcode\s*=\s*'P0001'/i.test(statement), `${file}: ${text} is raised with P0001`).toBe(true);
        continue;
      }
      expect(text, `${file}: a raise whose text is neither a key nor a listed internal check`).toMatch(KEY);
      // The SQLSTATE the app sees: P0001 unless the raise names one. A condition name
      // (errcode = 'insufficient_privilege') or any other spelling fails here, so a key is never
      // checked under the wrong code.
      const named = /\berrcode\s*=\s*'([^']*)'/i.exec(statement);
      expect(/\berrcode\b/i.test(statement) === !!named, `${file}: an errcode this spec can't read: ${statement}`).toBe(true);
      if (named) expect(named[1], `${file}: errcode must be a 5-character SQLSTATE: ${statement}`).toMatch(/^[0-9A-Z]{5}$/);
      const errcode = named?.[1] ?? "P0001";
      found.push({ file, key: text, errcode });
    }
  }
  return { found, statements, words };
}

test("every key a migration raises has a message, for the error code it is raised with", () => {
  const { found, statements, words } = raises();
  // Cross-check: every `raise` word in the raw files is a statement the loop read.
  expect(statements, "raise statements read vs raise words in the raw files").toBe(words);
  expect(found.length, "keys found").toBeGreaterThan(0);
  for (const { file, key, errcode } of found) {
    const where = `${file}: ${key} (${errcode})`;
    expect(Object.hasOwn(DB_ERROR_KEYS, key), `${where} has no entry in DB_ERROR_KEYS`).toBe(true);
    // The error PostgREST hands the app: the SQLSTATE as `code`, the raised text as `message`.
    expect(dbErrorCode({ code: errcode, message: key }), where).toBe(DB_ERROR_KEYS[key]);
  }
});

test("every key in the mapping is raised by a migration and has a message", () => {
  const raised = new Set(raises().found.map((r) => r.key));
  for (const [key, message] of Object.entries(DB_ERROR_KEYS)) {
    expect(raised.has(key), `${key} is mapped but no migration raises it`).toBe(true);
    expect(Object.hasOwn(MESSAGES, message), `${key} maps to ${message}, not in MESSAGES`).toBe(true);
  }
});

test("anything else is not a key: no message, so the caller logs it and answers generally", () => {
  expect(dbErrorCode({ code: "P0001", message: "toString" })).toBeUndefined();
  expect(dbErrorCode({ code: "P0001", message: "__proto__" })).toBeUndefined();
  expect(dbErrorCode({ code: "P0001", message: "no_such_key" })).toBeUndefined();
  expect(dbErrorCode({ code: "P0001" })).toBeUndefined();
  // A key under another SQLSTATE is not the function's answer (a unique violation's message, say).
  expect(dbErrorCode({ code: "23505", message: "already_member" })).toBeUndefined();
  expect(dbErrorCode({ code: "PGRST116", message: "invitation_invalid" })).toBeUndefined();
  // Every 42501 is a refusal: RLS on a write, a missing grant, or a function's not_allowed.
  expect(dbErrorCode({ code: "42501", message: "new row violates row-level security policy" })).toBe("not-allowed");
});

// Check constraints a form answers by name (issue #79, ADR 0046): the text rule refuses more than a
// form's own checks see, and only the constraint for that form's input may answer with its message.
test("every check constraint in the mapping is added by a migration and has a message", () => {
  const files = readdirSync(MIGRATIONS).filter((name) => name.endsWith(".sql"));
  const sql = files.map((file) => code(readFileSync(join(MIGRATIONS, file), "utf8"))).join("\n");
  expect(Object.keys(CHECK_ERRORS).length, "mapped constraints").toBeGreaterThan(0);
  for (const [name, message] of Object.entries(CHECK_ERRORS)) {
    expect(new RegExp(`\\bconstraint\\s+${name}\\s+check\\b`, "i").test(sql), `${name} is mapped but no migration adds it`).toBe(true);
    expect(Object.hasOwn(MESSAGES, message), `${name} maps to ${message}, not in MESSAGES`).toBe(true);
  }
});

test("a check violation gets a form's message only for a mapped constraint", () => {
  // The message PostgREST passes on from Postgres (measured on the local stack).
  const violation = (name: string) => ({
    code: "23514",
    message: `new row for relation "projects" violates check constraint "${name}"`,
  });
  expect(dbErrorCode(violation("workspaces_name_text"))).toBe("workspace-name-invalid");
  expect(dbErrorCode(violation("projects_name_text"))).toBe("project-name-invalid");
  expect(dbErrorCode(violation("invitations_email_text"))).toBe("invalid-email");
  // Any other check is a bug to log, not the user's input: no message.
  expect(dbErrorCode(violation("projects_status_check"))).toBeUndefined();
  expect(dbErrorCode(violation("toString"))).toBeUndefined();
  expect(dbErrorCode({ code: "23514" })).toBeUndefined();
  // A mapped name under another SQLSTATE is not a check violation.
  expect(
    dbErrorCode({ code: "23505", message: 'duplicate key value violates unique constraint "projects_name_text"' }),
  ).toBeUndefined();
});

