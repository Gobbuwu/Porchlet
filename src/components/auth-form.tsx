"use client";

import { useActionState, useLayoutEffect, useState, type ReactNode } from "react";
import type { FormAnswer } from "@/lib/form-answer";
import { AnswerText } from "./answer-text";
import { EmailField } from "./fields";

type Props = {
  action: (state: FormAnswer, formData: FormData) => Promise<FormAnswer>;
  /** The form's answer from the URL: pageAnswers(searchParams, ...).form(key). */
  initialState?: FormAnswer;
  submitLabel: string;
  /** Several submit buttons in place of the one (an approve / request changes form): each posts
   * its `name` and `value`, and works as a native post too. `submitLabel` is then unused. */
  choices?: { label: string; name: string; value: string }[];
  /** For an action that can't be undone: the question, naming the item, and any field it needs. It
   * and the submit button then sit in a closed <details>, which works without JavaScript; closing it
   * changes nothing. */
  confirm?: ReactNode;
  /** Show the email field first, keeping what was typed after a failed attempt. */
  withEmail?: boolean;
  /** The page's one main action (ADR 0073): fills the button, or the first of `choices`. */
  primary?: boolean;
  /** A second choice on the submit button's line, such as a link to the other way in. */
  beside?: ReactNode;
  children?: ReactNode;
};

// A form posted to a Server Action. With JavaScript, the result shows without a full page load.
// Posted without it (or before React hydrated), the action redirects back with a message code and
// the page passes that message in as `initialState` (ADR 0018). Messages are announced to screen
// readers.
//
// Next.js keeps recently visited pages alive, hidden, in React's Activity and shows them again with
// their state (node_modules/next/dist/docs/01-app/02-guides/preserving-ui-state.md), and
// useActionState reads `initialState` only once. So a page shown again would keep its last answer and
// ignore the message its new URL carries (measured: /reset kept "Your email is confirmed" after a
// login sent it there with a different message). The form therefore starts over each time its page
// is hidden, and whenever the page hands it a different initial message.
export function AuthForm(props: Props) {
  const [visit, setVisit] = useState(0);
  // Runs when Activity hides the page (and on unmount, where it does nothing).
  useLayoutEffect(() => () => setVisit((v) => v + 1), []);
  return <ActionForm key={`${visit}:${JSON.stringify(props.initialState ?? {})}`} {...props} />;
}

function ActionForm({
  action,
  initialState = {},
  submitLabel,
  choices,
  confirm,
  withEmail = false,
  primary = false,
  beside,
  children,
}: Props) {
  const [state, formAction, pending] = useActionState(action, initialState);
  const submit = (
    <button type="submit" className={primary ? "primary" : undefined} disabled={pending}>
      {submitLabel}
    </button>
  );
  return (
    <form action={formAction} className="stack">
      {withEmail ? <EmailField defaultValue={state.email} /> : null}
      {children}
      {state.error ? (
        <p role="alert" className="error">
          <AnswerText text={state.error} />
        </p>
      ) : null}
      {state.notice ? (
        <p role="status" className="notice">
          {state.notice}
        </p>
      ) : null}
      {choices ? (
        <div className="actions">
          {choices.map((c, i) => (
            <button key={c.value} className={primary && i === 0 ? "primary" : undefined} type="submit" name={c.name} value={c.value} disabled={pending}>
              {c.label}
            </button>
          ))}
        </div>
      ) : confirm ? (
        <details>
          <summary>{submitLabel}…</summary>
          {typeof confirm === "string" ? <p>{confirm}</p> : <div className="stack">{confirm}</div>}
          {submit}
        </details>
      ) : beside ? (
        <div className="actions">
          {submit}
          {beside}
        </div>
      ) : (
        submit
      )}
    </form>
  );
}
