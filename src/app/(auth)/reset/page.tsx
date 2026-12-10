import type { Metadata } from "next";
import Link from "next/link";
import { AuthForm } from "@/components/auth-form";
import { PasswordField } from "@/components/fields";
import { startedFromEmailedLink } from "@/lib/auth/session";
import { PageAnswer } from "@/components/page-answer";
import { ONLY_FORM, pageAnswers, readAnswer } from "@/lib/form-answer";
import { createClient } from "@/lib/supabase/server";
import { redirectIfUnavailable } from "@/lib/supabase/unavailable";
import { logOut, setNewPassword } from "../actions";

export const metadata: Metadata = { title: "Choose a new password · Porchlet" };

// Reached from the reset email (/auth/confirm verifies the link and signs the user in first), after
// a login with a common or breached password (ADR 0021), or by a signed-in user changing it.
export default async function ResetPage({ searchParams }: PageProps<"/reset">) {
  const params = await searchParams;
  const supabase = await createClient();
  const { data, error: claimsError } = await supabase.auth.getClaims();
  redirectIfUnavailable("/reset claims", claimsError);
  if (!data?.claims?.sub) {
    // These codes come with a password session (the login check's redirect, or the form's answer
    // once the session ended); that visitor never had a reset link, so the reset-link text would be
    // wrong (ADR 0023).
    const { error } = readAnswer(params);
    const passwordSession = error === "password-change-required" || error === "session-ended";
    return (
      <main className="narrow">
        <h1>Choose a new password</h1>
        {passwordSession ? (
          <p role="alert" className="error">
            Your session has ended. <Link href="/login">Log in again</Link>.
          </p>
        ) : (
          <p role="alert" className="error">
            Your reset link has expired. <Link href="/forgot">Ask for a new one</Link>.
          </p>
        )}
      </main>
    );
  }
  // Supabase Auth asks for the current password unless the session came from an emailed link
  // (require_current_password, ADR 0023), so the field shows only when it will be checked.
  const askCurrent = !startedFromEmailedLink(data.claims.amr);
  const answers = pageAnswers(params, [ONLY_FORM]);
  return (
    <main className="narrow">
      <h1>Choose a new password</h1>
      <PageAnswer answer={answers.top} />
      <AuthForm action={setNewPassword} initialState={answers.form(ONLY_FORM)} submitLabel="Save new password">
        {askCurrent ? <PasswordField label="Current password" name="current_password" autoComplete="current-password" /> : null}
        <PasswordField label="New password (at least 12 characters)" autoComplete="new-password" />
      </AuthForm>
      {/* A session that must change its password (ADR 0021, ADR 0023) can't reach /w, so it logs out here. */}
      <form action={logOut}>
        <button type="submit">Log out</button>
      </form>
    </main>
  );
}
