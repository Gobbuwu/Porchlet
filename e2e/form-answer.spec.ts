import { expect, test } from "@playwright/test";
import { MESSAGES, type MessageCode } from "../src/lib/auth/messages";
import { answerUrl, ONLY_FORM, pageAnswers, readAnswer } from "../src/lib/form-answer";

// The form answer's round trip (GLOSSARY.md; ADR 0018, ADR 0025) with no browser or server: what a
// Server Action puts in the URL when it answers a native form post, and what the page reads back.

const BASE = "http://porchlet.invalid";
const WID = "6f1c2b9e-3d4a-4e5f-8a7b-1c2d3e4f5a6b";
const CODES = Object.keys(MESSAGES) as MessageCode[];

// A URL's query as Next.js hands it to a page: one string per name, or an array when the name
// repeats. Built without a prototype, so a name such as __proto__ is an ordinary key.
function params(url: string): Record<string, string | string[] | undefined> {
  const out: Record<string, string | string[] | undefined> = Object.create(null);
  for (const [name, value] of new URL(url, BASE).searchParams) {
    const prev = out[name];
    out[name] = prev === undefined ? value : [...(Array.isArray(prev) ? prev : [prev]), value];
  }
  return out;
}

test("an encoded outcome decodes to the same typed code on the posted form", () => {
  const pages = ["/w", `/w/${WID}`, "/reset", `/login?${new URLSearchParams({ next: `/invite?token=abc` })}`];
  const forms = [ONLY_FORM, "create-project", `rename-${WID}`];
  for (const page of pages) {
    for (const form of forms) {
      for (const code of CODES) {
        for (const kind of ["error", "notice"] as const) {
          const url = answerUrl(page, { [kind]: code }, form);
          const where = `${kind} ${code} on ${page} form "${form}": ${url}`;
          // A same-site path that keeps the page's own query (the login page's `next`).
          expect(url.startsWith("/") && !url.startsWith("//"), where).toBe(true);
          const sent = new URL(url, BASE);
          const target = new URL(page, BASE);
          expect(sent.pathname, where).toBe(target.pathname);
          for (const [name, value] of target.searchParams) expect(sent.searchParams.get(name), where).toBe(value);
          // The typed code comes back, for the form that was posted.
          expect(readAnswer(params(url)), where).toEqual({ [kind]: code, form });
          // And its fixed text shows on that form only.
          const shown = pageAnswers(params(url), [form, "invite"]);
          expect(shown.form(form), where).toEqual({ [kind]: MESSAGES[code] });
          expect(shown.form("invite"), where).toEqual({});
          expect(shown.top, where).toEqual({});
        }
      }
    }
  }
  // Both at once, as a form answer may carry.
  const both = answerUrl("/forgot", { error: "too-many-attempts", notice: "reset-sent" });
  expect(readAnswer(params(both))).toEqual({ error: "too-many-attempts", notice: "reset-sent", form: ONLY_FORM });
});

test("the two side doors are notices from the message list, word for word", () => {
  expect(MESSAGES["password-changed"]).toBe("Your password has been changed.");
  expect(MESSAGES["signed-out"]).toBe("You are signed out.");
  // The old hand-built parameters mean nothing now.
  for (const old of ["/w?password=changed", "/login?signed_out=1"]) {
    expect(readAnswer(params(old)), old).toEqual({ form: ONLY_FORM });
    expect(pageAnswers(params(old), [ONLY_FORM]).top, old).toEqual({});
    expect(pageAnswers(params(old), [ONLY_FORM]).form(ONLY_FORM), old).toEqual({});
  }
});

test("unknown codes, and names such as __proto__, decode to nothing", () => {
  const bad = [
    "",
    "nope",
    "__proto__",
    "constructor",
    "prototype",
    "toString",
    "hasOwnProperty",
    "valueOf",
    "__defineGetter__",
    "NOT-ALLOWED",
    " not-allowed",
    "not-allowed ",
    "not-allowed\u0000",
    "You can't do that in this workspace.",
    MESSAGES["not-allowed"],
  ];
  for (const code of bad) {
    for (const form of [undefined, ONLY_FORM, "invite", "__proto__"]) {
      const query = new URLSearchParams({ error: code, notice: code, ...(form === undefined ? {} : { form }) });
      const p = params(`/w?${query}`);
      const where = `${JSON.stringify(code)} form ${JSON.stringify(form)}`;
      const answer = readAnswer(p);
      expect(answer.error, where).toBeUndefined();
      expect(answer.notice, where).toBeUndefined();
      const shown = pageAnswers(p, [ONLY_FORM, "invite"]);
      expect(shown.top, where).toEqual({});
      expect(shown.form(ONLY_FORM), where).toEqual({});
      expect(shown.form("invite"), where).toEqual({});
      expect(shown.form("__proto__"), where).toEqual({});
    }
  }
  // A repeated name is not one code: nothing, as a page never chooses between two.
  const twice = params("/w?error=not-allowed&error=not-allowed&notice=project-created&notice=left-workspace");
  expect(readAnswer(twice).error).toBeUndefined();
  expect(readAnswer(twice).notice).toBeUndefined();
  expect(pageAnswers(twice, [ONLY_FORM]).top).toEqual({});
  expect(pageAnswers(twice, [ONLY_FORM]).form(ONLY_FORM)).toEqual({});
  // Codes are read only from `error` and `notice`.
  const elsewhere = params("/w?message=not-allowed&__proto__=not-allowed&form=not-allowed");
  expect(pageAnswers(elsewhere, [ONLY_FORM, "not-allowed"]).top).toEqual({});
  expect(pageAnswers(elsewhere, [ONLY_FORM, "not-allowed"]).form("not-allowed")).toEqual({});
});

test("a message for a form not on the page comes back page-level", () => {
  const notAllowed = MESSAGES["not-allowed"];
  // A member removed since the page loaded: their form is gone, so the answer shows at the top.
  const gone = params(answerUrl(`/w/${WID}`, { error: "not-allowed" }, `member-${WID}`));
  const page = pageAnswers(gone, ["create-project", "invite"]);
  expect(page.top).toEqual({ error: notAllowed });
  expect(page.form("create-project")).toEqual({});
  expect(page.form("invite")).toEqual({});
  // Asking for a form the page didn't name never shows the message twice.
  expect(page.form(`member-${WID}`)).toEqual({});

  // An answer with no form key (a malformed id, or a success) on a page whose forms all have keys.
  const guard = params(answerUrl("/w", { error: "not-allowed" }));
  expect(pageAnswers(guard, ["create-workspace"]).top).toEqual({ error: notAllowed });
  expect(pageAnswers(guard, []).top).toEqual({ error: notAllowed });
  const created = params(answerUrl(`/w/${WID}`, { notice: "project-created" }));
  expect(pageAnswers(created, ["create-project"]).top).toEqual({ notice: MESSAGES["project-created"] });
  expect(pageAnswers(created, ["create-project"]).form("create-project")).toEqual({});

  // The same answer on a page whose only form has no key goes to that form.
  const login = params(answerUrl("/login", { error: "wrong-credentials" }));
  expect(pageAnswers(login, [ONLY_FORM]).form(ONLY_FORM)).toEqual({ error: MESSAGES["wrong-credentials"] });
  expect(pageAnswers(login, [ONLY_FORM]).top).toEqual({});

  // Logging out answers the log-out form, which the login page doesn't show.
  const signedOut = params(answerUrl("/login", { notice: "signed-out" }, "log-out"));
  expect(pageAnswers(signedOut, [ONLY_FORM]).top).toEqual({ notice: MESSAGES["signed-out"] });
  expect(pageAnswers(signedOut, [ONLY_FORM]).form(ONLY_FORM)).toEqual({});

  // A form value that isn't one string matches no form.
  const odd = params(`/w?error=not-allowed&form=invite&form=invite`);
  expect(pageAnswers(odd, ["invite", ONLY_FORM]).top).toEqual({ error: notAllowed });
  expect(pageAnswers(odd, ["invite", ONLY_FORM]).form("invite")).toEqual({});
});

test("an answer replaces any message or form key already in the page's query", () => {
  // Added after /code-review: answerUrl() kept these, so an old key could move a success onto a form.
  const stale = `/w/${WID}?form=invite&error=not-allowed&notice=invite-sent`;
  expect(readAnswer(params(answerUrl(stale, { notice: "project-created" })))).toEqual({
    notice: "project-created",
    form: ONLY_FORM,
  });
  expect(readAnswer(params(answerUrl(stale, { error: "not-allowed" }, "leave")))).toEqual({
    error: "not-allowed",
    form: "leave",
  });
  expect(answerUrl("/login?next=%2Fw&signed_out=1&form=x", { error: "wrong-credentials" })).toBe(
    "/login?next=%2Fw&signed_out=1&error=wrong-credentials",
  );
});
