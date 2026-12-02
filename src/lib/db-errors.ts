import type { MessageCode } from "@/lib/auth/messages";

// The one mapping from what the database functions raise to the message a form shows (ADR 0042).
// Every key a migration raises is here, and nothing else: e2e/db-error-keys.spec.ts reads the
// migrations and checks both ways. Auth errors have their own mapping (src/lib/auth/messages.ts).

// Raised as `raise exception '<key>' using errcode = ...` (P0001, or 42501 for not_allowed).
export const DB_ERROR_KEYS: Readonly<Record<string, MessageCode>> = {
  not_allowed: "not-allowed",
  invalid_email: "invalid-email",
  already_member: "already-member",
  invitation_pending: "invite-pending",
  workspace_invitation_limit: "invite-workspace-limit",
  hourly_invitation_limit: "invite-hourly-limit",
  invitation_invalid: "invite-invalid",
  invitation_used: "invite-used",
  invitation_expired: "invite-expired",
  invitation_wrong_account: "invite-wrong-account",
  email_not_confirmed: "email-not-confirmed",
};

/**
 * The message for a database error, or undefined when it is none of the known answers (the caller
 * logs it by code and answers generally). 42501 is always a refusal: RLS on a write, a missing
 * grant, or a function's not_allowed, which all get the same answer. 23514 (a check constraint
 * refused the row) is the form's own message for its input, `invalid`, when the caller names one:
 * the text rule (ADR 0039, ADR 0046) refuses more than a form's own checks see, such as a hidden
 * character. Otherwise only a P0001 whose message is a key counts.
 */
export function dbErrorCode(
  error: { code?: string; message?: string },
  invalid?: MessageCode,
): MessageCode | undefined {
  if (error.code === "42501") return "not-allowed";
  if (error.code === "23514") return invalid;
  if (error.code !== "P0001" || !error.message) return undefined;
  return Object.hasOwn(DB_ERROR_KEYS, error.message) ? DB_ERROR_KEYS[error.message] : undefined;
}
