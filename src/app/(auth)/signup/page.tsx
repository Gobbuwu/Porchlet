import type { Metadata } from "next";
import Link from "next/link";
import { AuthForm } from "@/components/auth-form";
import { PageAnswer } from "@/components/page-answer";
import { ONLY_FORM, pageAnswers } from "@/lib/form-answer";
import { signUp } from "../actions";

export const metadata: Metadata = { title: "Create an account · Porchlet" };

export default async function SignupPage({ searchParams }: PageProps<"/signup">) {
  const answers = pageAnswers(await searchParams, [ONLY_FORM]);
  return (
    <main className="narrow">
      <h1>Create an account</h1>
      <PageAnswer answer={answers.top} />
      {/* Only the email: the password is chosen after the confirm link proves the address (ADR 0027). */}
      <AuthForm action={signUp} initialState={answers.form(ONLY_FORM)} submitLabel="Create account" primary withEmail />
      <p>We&apos;ll email you a link. After you confirm your email, you choose your password.</p>
      <p>
        Confirmed your email but left before choosing a password? <Link href="/forgot">Choose one here</Link>.
      </p>
      <p>
        Already have an account? <Link href="/login">Log in</Link>
      </p>
    </main>
  );
}
