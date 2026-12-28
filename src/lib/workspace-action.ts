import { redirect } from "next/navigation";
import { GENERIC_ERROR, type MessageCode } from "@/lib/auth/messages";
import { dbErrorCode } from "@/lib/db-errors";
import { answer, field, type FormAnswer, redirectWithAnswer } from "@/lib/form-answer";
import { securityLog } from "@/lib/security-log";
import { createClient } from "@/lib/supabase/server";

// A workspace action (GLOSSARY.md, ADR 0042): a signed-in write to a workspace, as a Server Action.
// This module runs the order every one of them follows, so each action states only what differs:
//   1. the ID guard on the fields it names (a malformed one answers the workspaces list, at the top);
//   2. the signed-in check (else a redirect to log in, back to the page afterwards);
//   3. the action's field checks;
//   4. its one database call, as the signed-in user with the publishable key;
//   5. the answer: a database error through the one mapping (src/lib/db-errors.ts); no rows changed
//      as "not allowed" unless the action says otherwise; no value back as the general error; else
//      the action's success notice. An owner-only write (`owner`) that RLS refuses to a session below
//      AAL2 answers "mfa-required" instead (ADR 0050 decision 3, below).
// RLS and the security-definer functions decide every write (ADR 0004, ADR 0006); the module only
// picks the message. Steps after the call (the invite email, the new-link cookie; in M3, storing a
// file's bytes) stay in the action's `done`, so the module never needs the secret key (ADR 0005).
// Server Actions can be posted without the proxy's page checks, which is why step 2 is here.
// Next.js refuses a Server Action POST whose Origin is another site (measured in M1).

export type Supabase = Awaited<ReturnType<typeof createClient>>;

const REFUSED: unique symbol = Symbol("refused");

/** An action's refusal, from its field checks or its `done`: answered on the posted form. */
export type Refusal = { readonly [REFUSED]: MessageCode };

export function refuse(code: MessageCode): Refusal {
  return { [REFUSED]: code };
}

function isRefusal(value: unknown): value is Refusal {
  return typeof value === "object" && value !== null && REFUSED in value;
}

/** A success: a redirect to `to` (default: the action's page) with the notice, on both paths. */
export type Success = { notice: MessageCode; to?: string };

type Ids<K extends string> = Readonly<Record<K, string>>;

export type ActionContext<K extends string> = { supabase: Supabase; uid: string; ids: Ids<K>; page: string };

// What a PostgREST call resolves to, as far as this module reads it.
type DbResult<D> = { data: D | null; error: { code?: string; message?: string } | null };

/**
 * What a call gives back when it succeeds: "rows" for an update or delete with .select() (no row
 * back means nothing changed), "value" for an RPC that returns one, "nothing" for an insert with
 * no .select().
 */
export type Returns = "rows" | "value" | "nothing";

/**
 * How a call's data reads when it had no error. postgrest-js answers `data: null, error: null` for
 * a 2xx with an empty body, so null is never a success unless the call returns nothing.
 */
export function readData(returns: Returns, data: unknown): "ok" | "no-rows" | "missing" {
  switch (returns) {
    case "nothing":
      return "ok";
    case "rows":
      return Array.isArray(data) && data.length > 0 ? "ok" : "no-rows";
    case "value":
      return data === null || data === undefined ? "missing" : "ok";
    default: {
      // A new kind of call must say how its data reads: tsc fails here until it does.
      const unhandled: never = returns;
      throw new Error(`unhandled returns kind: ${String(unhandled)}`);
    }
  }
}

export type WorkspaceAction<K extends string, V, D> = {
  /** Names the action in logs ("<name> failed: code=..."). */
  name: string;
  /** The ID fields the action names, each with its format check. */
  ids: Readonly<Record<K, (value: string) => boolean>>;
  /** Where a malformed ID is answered: by default the workspaces list, "not allowed", no form key. */
  malformed?: { page: string; error: MessageCode };
  /** The page the form is on: answers go back to it, and log in returns to it. */
  page: string | ((ids: Ids<K>) => string);
  /** The posted form's key on that page (ONLY_FORM for a page's only form). */
  form: string | ((ids: Ids<K>) => string);
  /** The email typed, sent back with every refusal after sign-in so the form keeps it. */
  email?: (formData: FormData) => string;
  /** The field checks: the values the call needs, or a refusal. */
  input?: (formData: FormData) => V | Refusal;
  /**
   * Marks a write that only a workspace's owners may do, and names the workspace. Their policies need
   * AAL2 (ADR 0050 decision 3), and RLS refuses the rest as 42501 or as no rows, which are also what
   * a client gets. So when such a refusal comes to a session below AAL2 that belongs to an owner (or
   * to a user whose factor must be proved first), the answer is "mfa-required", with its link to
   * Settings, not "not allowed". UX only: RLS has decided already. A definer function raises
   * mfa_required itself, so the actions that call one don't need this.
   */
  owner?: (ids: Ids<K>) => string;
  /** The one database call. */
  call: (ctx: ActionContext<K>, input: V) => PromiseLike<DbResult<D>>;
  /** What the call gives back on success; see Returns. */
  returns: Returns;
  /** The answer when a "rows" call changed none; "not-allowed" when absent. */
  noRows?: (ctx: ActionContext<K>) => PromiseLike<MessageCode>;
  /** After a call with no error: the steps that follow it, then the success (or a refusal). `data`
   * is non-null for "rows" and "value" calls. */
  done: (data: D, ctx: ActionContext<K>, input: V) => Success | Refusal | Promise<Success | Refusal>;
};

/** Runs a workspace action for a posted form; see the steps above. */
export async function runWorkspaceAction<K extends string, V, D>(
  formData: FormData,
  action: WorkspaceAction<K, V, D>,
): Promise<FormAnswer> {
  const malformed = action.malformed ?? { page: "/w", error: "not-allowed" };
  const ids = {} as Record<K, string>;
  for (const name of Object.keys(action.ids) as K[]) {
    const value = field(formData, name);
    if (!action.ids[name](value)) {
      securityLog("workspace-action", "failure", { reason: malformed.error, action: action.name });
      return answer(malformed.page, { error: malformed.error });
    }
    ids[name] = value;
  }
  const page = typeof action.page === "string" ? action.page : action.page(ids);
  const form = typeof action.form === "string" ? action.form : action.form(ids);

  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getClaims();
  const uid = auth?.claims?.sub;
  if (!uid) redirect(`/login?${new URLSearchParams({ next: page })}`);

  const email = action.email?.(formData);
  const refused = (error: MessageCode) => {
    securityLog("workspace-action", "failure", { reason: error, action: action.name, user: uid });
    return answer(page, email === undefined ? { error } : { error, email }, form);
  };

  const input = action.input ? action.input(formData) : (undefined as V);
  if (isRefusal(input)) return refused(input[REFUSED]);
  const ctx: ActionContext<K> = { supabase, uid, ids, page };
  const { data, error } = await action.call(ctx, input);
  const belowAal2 = auth?.claims?.aal !== "aal2";
  if (error) {
    if (error.code === "42501" && action.owner && belowAal2 && (await mustProveSecondFactor(ctx, action.owner(ids)))) {
      return refused("mfa-required");
    }
    const code = dbErrorCode(error);
    if (!code) console.warn(`${action.name} failed: code=${error.code}`);
    return refused(code ?? GENERIC_ERROR);
  }
  const read = readData(action.returns, data);
  if (read === "no-rows" && action.owner && belowAal2 && (await mustProveSecondFactor(ctx, action.owner(ids)))) {
    return refused("mfa-required");
  }
  if (read === "no-rows") return refused(action.noRows ? await action.noRows(ctx) : "not-allowed");
  if (read === "missing") return refused(GENERIC_ERROR);
  const result = await action.done(data as D, ctx, input);
  if (isRefusal(result)) return refused(result[REFUSED]);
  redirectWithAnswer(result.to ?? page, { notice: result.notice });
}

/**
 * Whether a session below AAL2 that an owner-only write was refused to is one that two-factor
 * sign-in would let through: the user is an owner of the workspace, or has a verified factor to
 * prove first (Supabase's nextLevel is aal2). A user with a factor sees no rows at AAL1 (ADR 0050
 * decision 2), so the membership read alone can't tell them from a stranger. A client of the
 * workspace, or a stranger, gets the plain "not allowed": a second factor would not change that.
 */
async function mustProveSecondFactor({ supabase, uid }: { supabase: Supabase; uid: string }, workspaceId: string): Promise<boolean> {
  const { data } = await supabase
    .from("workspace_members")
    .select("role")
    .eq("workspace_id", workspaceId)
    .eq("user_id", uid)
    .maybeSingle<{ role: string }>();
  if (data?.role === "owner") return true;
  const level = (await supabase.auth.mfa.getAuthenticatorAssuranceLevel()).data;
  return level?.nextLevel === "aal2";
}
