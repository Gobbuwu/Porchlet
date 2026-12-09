// What /setup shows after a post (ADR 0056, spec #147 US7): a refusal by its key, or a report of
// which steps are done. A post is answered by a redirect to /setup (ADR 0018: it works without
// JavaScript), so the answer travels in the URL. It carries only keys and version numbers from the
// fixed lists below, never a token, SMTP value or email, and the page reads back only those: text
// taken from the URL is never shown. Pure: no `next/*` import.

export const FORMS = ["check", "configure", "claim"] as const;
export type SetupForm = (typeof FORMS)[number];

export const REFUSALS = {
  "too-many-attempts": "Too many attempts, try again later.",
  "something-went-wrong": "Something went wrong. Try again.",
  "project-ref-unknown":
    "This site doesn't know its Supabase project. Set SUPABASE_PROJECT_REF to the project's reference (the part of its dashboard URL after /project/), then restart the app.",
  "token-refused":
    "Supabase didn't accept this access token for this project. Create a token (a scoped one for this project only is best) at supabase.com/dashboard/account/tokens and paste it again.",
  "token-permission":
    "Supabase accepted this access token for this project but refused what Porchlet asked of it: the token lacks a permission it needs. Use a token with Project Settings read-write and Auth Config read-write (to change the Auth settings) and Database read-write (to run database queries), or an account-wide token, which has them all. Then try again.",
  "migrations-pending":
    "This project's database is missing migrations this version of Porchlet needs. Apply them from your machine with supabase db push, then check again.",
  "rate-limit-key-missing": "RATE_LIMIT_KEY is not set on the server, or is shorter than 32 characters. Set it (openssl rand -hex 32), then restart the app.",
  "site-url-invalid":
    "SITE_URL is not set to this site's origin. Set it to an https address with no path, for example https://portal.example.com, then restart the app.",
  "proxy-hops-invalid": "TRUSTED_PROXY_HOPS must be a whole number from 1 to 10, or unset. Fix it, then restart the app.",
  "smtp-required":
    "Fill in all six SMTP fields: host, port (1 to 65535), user, password, the sender's email address and the sender's name. Porchlet doesn't use Supabase's shared mailer.",
  "setup-incomplete":
    "Supabase Auth doesn't have Porchlet's settings yet, or the rate-limit key isn't stored. Run Configure first, then sign up at /signup, confirm your email and come back here.",
  "setup-locked": "Setup is already complete.",
  "account-not-found": "No account has that email. Sign up at /signup first.",
  "account-not-confirmed": "That account hasn't confirmed its email yet. Open the link in the email Porchlet sent, then try again.",
  "account-ambiguous": "More than one account matches that email. Use the exact address of the account you want.",
} as const;
export type Refusal = keyof typeof REFUSALS;

export const STEPS = ["token", "migrations", "server-values", "auth-settings", "key-hash", "admin"] as const;
export type Step = (typeof STEPS)[number];

export type Answer = {
  form: SetupForm;
  error?: Refusal;
  /** Migration versions the database lacks (with `migrations-pending`). */
  pending?: string[];
  /** The steps done (with a success): the others are missing. */
  done?: Step[];
};

const has = (list: readonly string[], v: string) => list.includes(v);

/** The query string for an answer, for a redirect to /setup. */
export function answerQuery(a: Answer): string {
  const q = new URLSearchParams({ form: a.form });
  if (a.error) q.set("error", a.error);
  if (a.pending?.length) q.set("pending", a.pending.join(","));
  if (a.done) q.set("done", a.done.join(","));
  return q.toString();
}

const one = (v: string | string[] | undefined) => (typeof v === "string" ? v : undefined);

/** The answer in /setup's query: only known keys and 14-digit versions; else null (no answer). */
export function readAnswer(params: Record<string, string | string[] | undefined>): Answer | null {
  const form = one(params.form);
  if (form === undefined || !has(FORMS, form)) return null;
  const answer: Answer = { form: form as SetupForm };
  const error = one(params.error);
  if (error !== undefined) {
    if (!Object.hasOwn(REFUSALS, error)) return null;
    answer.error = error as Refusal;
    const pending = one(params.pending)?.split(",").filter((v) => /^[0-9]{14}$/.test(v)) ?? [];
    if (error === "migrations-pending" && pending.length > 0) answer.pending = pending.slice(0, 200);
    return answer;
  }
  const done = one(params.done);
  if (done === undefined) return null;
  const listed = done.split(",");
  answer.done = STEPS.filter((s) => listed.includes(s));
  return answer;
}
