"use client";

import { useActionState, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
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
  /** A field that opens on the first press of one of `choices`; the next press sends it. Without
   * JavaScript the field is always there and the first press sends. */
  opens?: { choice: string; field: ReactNode };
  /** A second choice on the submit button's line, such as a link to the other way in. */
  beside?: ReactNode;
  /** Draw a tick beside the success message (an upload). */
  tick?: boolean;
  children?: ReactNode;
};

const never = () => () => {};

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
  opens,
  beside,
  tick = false,
  children,
}: Props) {
  const [state, formAction, pending] = useActionState(action, initialState);
  const ready = useSyncExternalStore(never, () => true, () => false);
  const [asked, setAsked] = useState(false);
  const closed = opens !== undefined && ready && !asked && state.error === undefined;
  const form = useRef<HTMLFormElement>(null);
  useLayoutEffect(() => {
    if (asked) form.current?.querySelector("textarea")?.focus();
  }, [asked]);
  const submit = (
    <button type="submit" className={primary ? "primary" : undefined} disabled={pending}>
      {submitLabel}
    </button>
  );
  return (
    <form ref={form} action={formAction} className="stack" data-ready={opens && ready ? "" : undefined} data-opens={opens ? "" : undefined}>
      {withEmail ? <EmailField defaultValue={state.email} /> : null}
      {children}
      {opens && !closed ? <div className="opens-field">{opens.field}</div> : null}
      {state.error ? (
        <p role="alert" className="error">
          <AnswerText text={state.error} />
        </p>
      ) : null}
      {state.notice ? (
        <p role="status" className="notice">
          {tick ? (
            <svg className="tick" viewBox="0 0 20 20" aria-hidden="true">
              <path d="M3.5 10.5 8 15l8.5-9.5" />
            </svg>
          ) : null}
          {state.notice}
        </p>
      ) : null}
      {choices ? (
        <div className="actions">
          {choices.map((c, i) => {
            const className = primary && i === 0 ? "primary" : c.value === opens?.choice ? "opener" : undefined;
            // Keyed apart: React would turn the pressed button into a submit button mid-click, and
            // the same click would then send the form.
            return closed && c.value === opens?.choice ? (
              <button key={`open-${c.value}`} className={className} type="button" onClick={() => setAsked(true)}>
                {c.label}
              </button>
            ) : (
              <button key={c.value} className={className} type="submit" name={c.name} value={c.value} disabled={pending}>
                {c.label}
              </button>
            );
          })}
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
