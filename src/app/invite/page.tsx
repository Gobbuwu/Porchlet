import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { AuthForm } from "@/components/auth-form";
import { LogOut } from "@/components/log-out";
import { PageAnswer } from "@/components/page-answer";
import { ONLY_FORM, pageAnswers } from "@/lib/form-answer";
import { isInviteToken } from "@/lib/invites";
import { createClient } from "@/lib/supabase/server";
import { redirectIfUnavailable } from "@/lib/supabase/unavailable";
import { acceptInvite } from "./actions";

export const metadata: Metadata = { title: "Join a workspace · Porchlet" };

// The invite link an owner copies, and where an invite email's link ends up when its sign-in part
// is already used (ADR 0024). Opening it changes nothing; the button accepts (threat T6). The page
// shows nothing about the workspace: the visitor isn't a member yet, so RLS shows them nothing.
export default async function InvitePage({ searchParams }: PageProps<"/invite">) {
  const params = await searchParams;
  const token = typeof params.token === "string" ? params.token : "";
  const supabase = await createClient();
  const { data, error: claimsError } = await supabase.auth.getClaims();
  redirectIfUnavailable("/invite claims", claimsError);
  // The proxy already sends signed-out visitors to /login with this page as `next`.
  if (!data?.claims?.sub) redirect(`/login?${new URLSearchParams({ next: `/invite?${new URLSearchParams({ token })}` })}`);
  const email = typeof data.claims.email === "string" ? data.claims.email : "";
  // An invalid token shows only its own error, with no form; any answer in the URL is left out.
  const answers = pageAnswers(params, [ONLY_FORM]);
  return (
    <main className="narrow">
      <h1>Join a workspace</h1>
      {isInviteToken(token) ? (
        <>
          <PageAnswer answer={answers.top} />
          <p>
            You were invited to a Porchlet workspace. You are logged in as <strong>{email}</strong>; the invitation
            must be for this address.
          </p>
          <AuthForm action={acceptInvite} initialState={answers.form(ONLY_FORM)} submitLabel="Join workspace" primary>
            <input type="hidden" name="token" value={token} />
          </AuthForm>
        </>
      ) : (
        <p role="alert" className="error">
          This invite link is not valid. Ask for a new one.
        </p>
      )}
      <LogOut />
    </main>
  );
}
