import { createHash } from "node:crypto";

/** Stands for an email address where the address itself must not be kept. Case-folded like Supabase Auth's lookup. */
export function emailKey(email: string): string {
  return createHash("sha256").update(email.trim().toLowerCase()).digest("hex").slice(0, 32);
}
