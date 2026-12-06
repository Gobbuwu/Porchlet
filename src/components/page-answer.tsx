import type { FormAnswer } from "@/lib/form-answer";
import { AnswerText } from "./answer-text";

// A form answer shown at the top of the page: one for a form the page doesn't show (ADR 0025), such
// as a success, which comes back without a form key, or the log-out form's answer on /login.
// From pageAnswers(searchParams, ...).top.
export function PageAnswer({ answer }: { answer: FormAnswer }) {
  return (
    <>
      {answer.notice ? (
        <p role="status" className="notice">
          {answer.notice}
        </p>
      ) : null}
      {answer.error ? (
        <p role="alert" className="error">
          <AnswerText text={answer.error} />
        </p>
      ) : null}
    </>
  );
}
