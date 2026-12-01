import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { MESSAGES, type MessageCode } from "@/lib/auth/messages";

// The form answer (GLOSSARY.md): the message a posted form gets back, from the Server Action's
// outcome to the text the page shows. This module owns the whole round trip, so a page only ever
// shows one of the fixed texts in MESSAGES, never text taken from the URL:
// - answer(): a refusal or notice, returned to a form React sent, or redirected for a native post
//   (ADR 0018);
// - redirectWithAnswer(): a redirect that carries a message on both paths (successes, and the
//   auth flow's redirects to another page);
// - answerUrl(): the URL either redirect uses (the proxy's password-change redirect too);
// - readAnswer() and pageAnswers(): the page's side, which reads back only codes in MESSAGES and
//   puts a message for a form the page doesn't show at the top (ADR 0025).

// What a form's Server Action returns: an error to show, or a notice (for example "check your
// email"), plus the email typed, so the form can keep it after React resets the form.
export type FormAnswer = { error?: string; notice?: string; email?: string };

// What an action answers, by code. `email` goes back only to a form React sent: it is not put in
// the URL, so a native post doesn't keep it.
export type Outcome = { error?: MessageCode; notice?: MessageCode; email?: string };

// The key of a page's only form, on the pages that have one form (the auth pages, /invite): its
// answers carry no `form` in the URL. Pages with several forms give each its own key, defined once
// beside the page and used by both the page and its actions.
export const ONLY_FORM = "";

// The answer a URL carries, as typed codes. `form` is the posted form's key; undefined when the URL
// names no single form (a repeated `form`), which matches no form on any page.
export type ReadAnswer = { error?: MessageCode; notice?: MessageCode; form?: string };

type Params = Record<string, string | string[] | undefined>;

// A text field of a posted form; "" when it is missing or is a file.
export function field(formData: FormData, name: string): string {
  const value = formData.get(name);
  return typeof value === "string" ? value : "";
}

/** `page` (a same-site path, which may have its own query) with the answer's codes and form key. */
export function answerUrl(page: string, outcome: Pick<Outcome, "error" | "notice">, form: string = ONLY_FORM): string {
  const url = new URL(page, "http://porchlet.invalid");
  // The answer replaces any in the page's own query, so an old message or form key can't stay.
  for (const name of ["error", "notice", "form"]) url.searchParams.delete(name);
  if (outcome.error) url.searchParams.set("error", outcome.error);
  if (outcome.notice) url.searchParams.set("notice", outcome.notice);
  if (form !== ONLY_FORM) url.searchParams.set("form", form);
  return url.pathname + url.search;
}

// Answers a form post from a Server Action. When the hydrated page sent it (React's fetch, which
// carries Next.js's Next-Action header), the result goes back to useActionState. A native form post
// (sent before React hydrated, or with JavaScript off) is redirected to `page` with the message
// code in the URL instead (Post/Redirect/Get), and the page shows the message: Next.js 16.4 renders
// the response to such a post by resuming the prerendered shell, and React's resume() takes no form
// state, so useActionState would show nothing (measured; ADR 0018, Next.js issue #99756).
//
// `form` names which of a page's forms the message is for, when it has several (the workspace
// page); the page shows a redirected message only on the form whose key matches (ADR 0025).
export async function answer(page: string, outcome: Outcome, form: string = ONLY_FORM): Promise<FormAnswer> {
  if ((await headers()).has("next-action")) {
    const state: FormAnswer = {};
    if (outcome.error) state.error = MESSAGES[outcome.error];
    if (outcome.notice) state.notice = MESSAGES[outcome.notice];
    if (outcome.email !== undefined) state.email = outcome.email;
    return state;
  }
  redirect(answerUrl(page, outcome, form));
}

// Redirects to `page` with a message, whichever way the form was sent: a success, so the page
// renders fresh data, or an answer that belongs on another page (the auth flow's redirects to
// /reset). With no `form`, the message shows on the page's only form, or at the top of a page whose
// forms all have keys.
export function redirectWithAnswer(page: string, outcome: Pick<Outcome, "error" | "notice">, form?: string): never {
  redirect(answerUrl(page, outcome, form));
}

/** The answer in a page's query: only codes in MESSAGES, each from a single value; else nothing. */
export function readAnswer(params: Params): ReadAnswer {
  const answer: ReadAnswer = {};
  const error = messageCode(params.error);
  const notice = messageCode(params.notice);
  if (error) answer.error = error;
  if (notice) answer.notice = notice;
  const form = params.form;
  if (form === undefined) answer.form = ONLY_FORM;
  else if (typeof form === "string") answer.form = form;
  return answer;
}

/**
 * The answer in a page's query, placed: `forms` are the keys of the forms the page shows (ONLY_FORM
 * for a page's only form). The message goes on the form it names when the page shows it, else at
 * the top (`top`): a form that is gone, such as a member already removed, or one this visitor
 * doesn't get. So it shows once, on the form or at the top.
 */
export function pageAnswers(params: Params, forms: Iterable<string>): { top: FormAnswer; form: (key: string) => FormAnswer } {
  const { form: posted, ...codes } = readAnswer(params);
  const state: FormAnswer = {};
  if (codes.error) state.error = MESSAGES[codes.error];
  if (codes.notice) state.notice = MESSAGES[codes.notice];
  const onForm = posted !== undefined && new Set(forms).has(posted);
  return {
    top: onForm ? {} : state,
    form: (key) => (onForm && key === posted ? state : {}),
  };
}

function messageCode(value: unknown): MessageCode | undefined {
  return typeof value === "string" && Object.hasOwn(MESSAGES, value) ? (value as MessageCode) : undefined;
}
