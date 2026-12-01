# 0037. One module owns the form answer, from a Server Action's outcome to the page

- Status: Accepted (2026-12-01, issue #68, PR 70). Amends [ADR 0018](0018-native-form-posts-redirect-with-message.md) and [ADR 0025](0025-workspace-pages-and-forms.md) section 2, whose decisions stand: a refusal goes back as state to a form React sent and is redirected for a native post, a success redirects with a notice on both paths, and a message shows on the form that was posted.

## Context

The architecture review of 2026-11-30 (candidate 1, ticket #68 under spec #48) found the round trip split up:
- `answer()` covered refusals only. Successes, the auth flow's error redirects and the proxy's password-change redirect built 16 query strings by hand, and nothing checked those codes against `MESSAGES`.
- Two side doors, `/w?password=changed` and `/login?signed_out=1`, showed text that wasn't in the message list.
- The page half was spread over `formStateFromParams` (`src/lib/auth/types.ts`), `messageText` and each page's own form keys and "show at the top" rule. The keys were spelled twice, once in the actions and once on the page.
- The reset page compared raw URL strings.

M3's file and approval forms would add more of each.

## Decision

1. `src/lib/form-answer.ts` owns every redirect that carries a message, and the page's reading of it:
   - `answer()` handles refusals as before.
   - `redirectWithAnswer()` handles successes, the auth flow's redirects to `/reset`, and logging out.
   - `answerUrl()` builds both kinds of URL; the proxy uses it too.
   - `readAnswer()` reads the answer back as typed codes.
   - `pageAnswers(params, forms)` takes the keys of the forms the page shows. It returns each form's answer plus the message for the top (the `PageAnswer` component).

   Codes are `MessageCode` going out, success codes included, and come back typed. Only a single value that is a key of `MESSAGES` is read. An answer replaces any `error`, `notice` or `form` already in the page's query.
2. The side doors become notices in `MESSAGES`, with the same texts: `/w?notice=password-changed` and `/login?notice=signed-out&form=log-out`.
   - The log-out form is on `/w` and `/reset`. Its answer shows at the top of `/login`, as before, because the login page doesn't show that form.
   - The key is needed because the login page's own form has no key (`ONLY_FORM`), and a keyless answer would land on that form.
3. The "show at the top" rule covers notices as well as errors, so an answer shows once: on the named form if the page shows it, else at the top.
   - Before, the workspace pages always showed a notice at the top, and on the named form too if the URL named one. An auth page showed nothing for an answer naming another form.
   - The app never makes either kind of URL, so only hand-made links see the difference.
4. Each page's form keys are defined once beside the page and used by both the page and its actions: `src/app/w/forms.ts`, `src/app/w/[wid]/forms.ts`, and `src/app/(auth)/forms.ts` for the log-out form. The module stays generic.
5. The form-state type moves into the module, renamed `FormAnswer` (GLOSSARY.md: "Form answer", avoid "form state"). `src/lib/auth/types.ts` and `messageText` go. The message table stays in `src/lib/auth/messages.ts`, and `AuthForm` keeps its name.

No options were measured: this is a refactor with one design, decided in the review. Point 2's `form=log-out` was the one choice. Leaving the key out would have moved "You are signed out." from the top of the page into the login form, and kept the line it replaced.

## Consequences

- A new form adds its key to its page's `forms.ts`, answers with `answer()` or `redirectWithAnswer()`, and its page lists the key in `pageAnswers()`. A misspelt message code fails `tsc`, which was measured with a probe.
- `e2e/form-answer.spec.ts` tests the round trip without a browser: every code as an error and as a notice; unknown codes and `__proto__`-style names; repeated names; the top-of-page cases; and stale keys in the page's query.
- No hand-built query string in `src` carries a message code. The grep is in PR 70.
- The proxy imports the module for `answerUrl()`, which also pulls in `next/headers` and `next/navigation`. The build passes, and the module calls neither at load time.
- When ADR 0018's URL codes can go (a Next.js release that renders native posts with their form state), this module is the one place to change.
