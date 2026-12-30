import type { Metadata } from "next";
import Link from "next/link";
import { AuthForm } from "@/components/auth-form";
import { Door } from "@/components/door";
import { PasswordField } from "@/components/fields";
import { ClosingDoor } from "@/components/moves/doorway";
import { safeNext } from "@/lib/auth/redirect";
import { PageAnswer } from "@/components/page-answer";
import { ONLY_FORM, pageAnswers } from "@/lib/form-answer";
import { logIn } from "../actions";

export const metadata: Metadata = { title: "Log in · Porchlet" };

export default async function LoginPage({ searchParams }: PageProps<"/login">) {
  const params = await searchParams;
  const next = safeNext(params.next);
  const answers = pageAnswers(params, [ONLY_FORM]);
  return (
    <Door>
      {params.notice === "signed-out" ? <ClosingDoor /> : null}
      <h1>Log in</h1>
      <PageAnswer answer={answers.top} />
      <AuthForm
        action={logIn}
        initialState={answers.form(ONLY_FORM)}
        submitLabel="Log in"
        primary
        withEmail
        beside={
          <Link className="button" href="/signup">
            Create an account
          </Link>
        }
      >
        <input type="hidden" name="next" value={next} />
        <PasswordField label="Password" autoComplete="current-password" aside={<Link href="/forgot">Forgot your password?</Link>} />
      </AuthForm>
    </Door>
  );
}
