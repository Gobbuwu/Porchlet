import Link from "next/link";
import { Door } from "@/components/door";
import { PageAnswer } from "@/components/page-answer";
import { pageAnswers } from "@/lib/form-answer";

// The home page also shows the notice a redirect brings here, such as "Your account has been
// deleted." after the account's owner deleted it (ADR 0052).
export default async function Home({ searchParams }: PageProps<"/">) {
  const answers = pageAnswers(await searchParams, []);
  return (
    <Door>
      <PageAnswer answer={answers.top} />
      <h1>Where clients see your work and say yes.</h1>
      <div className="actions">
        <Link className="button primary" href="/login">
          Log in
        </Link>
        <Link className="button" href="/signup">
          Create an account
        </Link>
      </div>
    </Door>
  );
}
