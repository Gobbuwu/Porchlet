import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { secondFactorStep } from "@/lib/auth/aal";
import { GENERIC_ERROR, MESSAGES } from "@/lib/auth/messages";
import { Door } from "@/components/door";
import { Pending } from "@/components/moves/form-status";
import { LogOut } from "@/components/log-out";
import { PageAnswer } from "@/components/page-answer";
import { safeNext } from "@/lib/auth/redirect";
import { ONLY_FORM, pageAnswers } from "@/lib/form-answer";
import { createClient } from "@/lib/supabase/server";
import { redirectIfUnavailable, UNAVAILABLE_PATH } from "@/lib/supabase/unavailable";
import { verifyMfa } from "../actions";

export const metadata: Metadata = { title: "Two-factor sign-in · Porchlet" };

// The second step of sign-in (ADR 0050): a session at AAL1 whose user has a verified factor is sent
// here by the proxy (and by the login action), and a right code raises it to AAL2.
export default async function MfaPage({ searchParams }: PageProps<"/mfa">) {
  const params = await searchParams;
  const next = safeNext(params.next);
  const supabase = await createClient();
  const { data: claims, error: claimsError } = await supabase.auth.getClaims();
  redirectIfUnavailable("/mfa claims", claimsError);
  if (!claims?.claims?.sub) redirect(`/login?${new URLSearchParams({ next: `/mfa?${new URLSearchParams({ next })}` })}`);
  const step = await secondFactorStep(supabase);
  if (step === "unavailable") redirect(UNAVAILABLE_PATH);
  // Nothing to prove: no verified factor, or already AAL2.
  if (step === "none") redirect(next);
  const answers = pageAnswers(params, [ONLY_FORM]);
  // What the page behind this step was about to say, such as "Authenticator removed.": the person
  // did that just now, and may never finish this step (spec #299 D17).
  const carried = pageAnswers(Object.fromEntries(new URL(next, "http://porchlet.invalid").searchParams), []).top;
  // Fail closed: when Supabase Auth can't say, or can't list the factors, the page shows an error
  // and no form. It doesn't redirect, so there is no loop with the proxy.
  const listed = step === "required" ? await supabase.auth.mfa.listFactors() : null;
  const factors = listed && !listed.error ? listed.data?.totp ?? [] : [];
  if (!factors.length) {
    return (
      <Door>
        <h1>Two-factor sign-in</h1>
        <p role="alert" className="error">
          {MESSAGES[GENERIC_ERROR]}
        </p>
        <LogOut />
      </Door>
    );
  }
  const error = answers.form(ONLY_FORM).error;
  return (
    <Door>
      <h1>Two-factor sign-in</h1>
      <PageAnswer answer={{ notice: carried.notice }} />
      <p>Enter the 6-digit code from your authenticator app.</p>
      <PageAnswer answer={answers.top} />
      {/* A plain form on the Server Action itself, so the action's own hidden fields stay in the page
          and an answer always comes back as a redirect (see verifyMfa). */}
      <form action={verifyMfa} className="stack">
        <input type="hidden" name="next" value={next} />
        {factors.length > 1 ? (
          <fieldset>
            <legend>Authenticator</legend>
            {factors.map((f, i) => (
              <label key={f.id}>
                <input type="radio" name="factor" value={f.id} defaultChecked={i === 0} required />
                {f.friendly_name ?? "Authenticator"}
              </label>
            ))}
          </fieldset>
        ) : (
          <input type="hidden" name="factor" value={factors[0].id} />
        )}
        <label>
          Code from your authenticator app
          <input name="code" type="text" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" minLength={6} maxLength={6} required />
        </label>
        {error ? (
          <p role="alert" className="error">
            {error}
          </p>
        ) : null}
        <Pending />
        <button type="submit" className="primary">
          Verify
        </button>
      </form>
      <LogOut />
    </Door>
  );
}
