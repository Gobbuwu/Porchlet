import Link from "next/link";
import { PageAnswer } from "@/components/page-answer";
import { pageAnswers } from "@/lib/form-answer";

// The home page also shows the notice a redirect brings here, such as "Your account has been
// deleted." after the account's owner deleted it (ADR 0052).
export default async function Home({ searchParams }: PageProps<"/">) {
  const answers = pageAnswers(await searchParams, []);
  return (
    <main className="narrow">
      <h1>Porchlet</h1>
      <PageAnswer answer={answers.top} />
      <p>A self-hosted client portal for freelancers.</p>
      <p>
        <Link href="/login">Log in</Link> or <Link href="/signup">create an account</Link>.
      </p>
    </main>
  );
}
