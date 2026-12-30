import type { Metadata } from "next";
import Link from "next/link";
import { AuthForm } from "@/components/auth-form";
import { PageAnswer } from "@/components/page-answer";
import { ONLY_FORM, pageAnswers } from "@/lib/form-answer";
import { requestReset } from "../actions";

export const metadata: Metadata = { title: "Reset your password · Porchlet" };

export default async function ForgotPage({ searchParams }: PageProps<"/forgot">) {
  const answers = pageAnswers(await searchParams, [ONLY_FORM]);
  return (
    <main className="narrow">
      <h1>Reset your password</h1>
      <PageAnswer answer={answers.top} />
      <p>Enter your email and we will send you a link to choose a new password.</p>
      <AuthForm action={requestReset} initialState={answers.form(ONLY_FORM)} submitLabel="Send reset link" primary withEmail />
      <p>
        <Link href="/login">Back to log in</Link>
      </p>
    </main>
  );
}
