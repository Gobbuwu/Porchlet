import { emailKey } from "@/lib/auth/email-key";
import type { MessageCode } from "@/lib/auth/messages";
import type { Refusal } from "@/lib/setup/answers";

// The security log (ADR 0070; ASVS 5.0.0 16.3): one line of JSON per event on the server's output,
// where the host keeps it with the rest of the app's log. Events, outcomes and reasons are types, not
// strings, so that nothing a visitor typed can be passed in by mistake.
export type SecurityEvent =
  | "sign-up"
  | "sign-in"
  | "sign-out"
  | "second-factor"
  | "password-check"
  | "password-reset-request"
  | "password-change"
  | "email-link"
  | "authenticator-add"
  | "authenticator-remove"
  | "sessions-end"
  | "account-delete"
  | "workspace-action"
  | "file-download"
  | "setup";

type Details = {
  /** Why it failed: the code of the message shown, or account-exists, which the sign-up page hides. */
  reason?: MessageCode | Refusal | "account-exists";
  user?: string;
  /** The address tried. Logged as the hash that the rate limits use, never as it is. */
  email?: string;
  /** The workspace action or setup step, by the name the code gives it. */
  action?: string;
};

export function securityLog(event: SecurityEvent, outcome: "success" | "failure", { reason, user, email, action }: Details = {}): void {
  const account = email === undefined ? undefined : emailKey(email);
  console.info(JSON.stringify({ time: new Date().toISOString(), type: "security", event, outcome, reason, action, user, account }));
}
