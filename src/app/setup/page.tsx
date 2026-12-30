import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { type Answer, readAnswer, REFUSALS, STEPS, type SetupForm, type Step } from "@/lib/setup/answers";
import { anonClient, setupLocked } from "@/lib/setup/lock";
import { checkAccess, claimAdmin, configureSupabase } from "./actions";

export const metadata: Metadata = { title: "Set up · Porchlet" };

const STEP_LABELS: Record<Step, string> = {
  token: "Supabase access token accepted",
  migrations: "Database migrations applied",
  "server-values": "Server settings valid (SITE_URL, RATE_LIMIT_KEY, TRUSTED_PROXY_HOPS)",
  "auth-settings": "Supabase Auth settings are Porchlet's",
  "key-hash": "Rate-limit key stored in the database",
  admin: "Instance admin claimed (setup locked)",
};

// The page is the wizard (ADR 0056): no session needed, so anyone can open it, and it answers 404
// to everyone once setup is locked, or when the lock can't be read. It is read at request time (it
// reads the query and the database), never prerendered.
export default async function SetupPage({ searchParams }: PageProps<"/setup">) {
  if (await setupLocked(await anonClient())) notFound();
  const answer = readAnswer(await searchParams);

  return (
    <main className="sectioned">
      <h1>Set up Porchlet</h1>
      <p>
        Three steps, in order. Each one asks for a Supabase access token that can reach this instance&apos;s project: it is used for
        that one request and never stored. A token limited to this project (Supabase dashboard, Account, Access Tokens, scoped token) is
        best; it needs the permissions to write Auth settings and to run database queries. Nothing here applies database migrations: run{" "}
        <code>supabase db push</code> yourself first.
      </p>

      <Region form="check" answer={answer}>
        <p>Checks the token, the migrations and this server&apos;s settings, and shows what is still missing. Changes nothing.</p>
        <form action={checkAccess} className="stack">
          <TokenField />
          <button type="submit">Check access</button>
        </form>
      </Region>

      <Region form="configure" answer={answer}>
        <p>
          Sets Supabase Auth to Porchlet&apos;s values (password rules, two-factor, email templates, your site URL) and stores the hash of
          this server&apos;s RATE_LIMIT_KEY. Porchlet needs your own SMTP server: Supabase&apos;s shared mailer is not used. You can run it
          again.
        </p>
        <form action={configureSupabase} className="stack">
          <TokenField />
          <Field name="smtp_host" label="SMTP host" autoComplete="off" />
          <Field name="smtp_port" label="SMTP port" autoComplete="off" inputMode="numeric" />
          <Field name="smtp_user" label="SMTP user" autoComplete="off" />
          <Field name="smtp_pass" label="SMTP password" type="password" autoComplete="off" />
          <Field name="smtp_admin_email" label="Sender email address" autoComplete="off" />
          <Field name="smtp_sender_name" label="Sender name" autoComplete="off" />
          <button type="submit">Configure Supabase</button>
        </form>
      </Region>

      <Region form="claim" answer={answer}>
        <p>
          After Configure, sign up at <a href="/signup">/signup</a> with the address that should run this instance and confirm the email
          Porchlet sends. Then enter that address here: the account becomes the instance admin and setup locks for good.
        </p>
        <form action={claimAdmin} className="stack">
          <TokenField />
          <Field name="email" label="Email of the account" autoComplete="off" inputMode="email" />
          <button type="submit">Make this account the admin</button>
        </form>
      </Region>
    </main>
  );
}

function TokenField() {
  return <Field name="token" label="Supabase access token" type="password" autoComplete="off" />;
}

// No `required`: the server checks every field, so a browser never blocks a post the wizard should
// answer. Every value is empty on every load.
function Field({ name, label, type = "text", autoComplete, inputMode }: { name: string; label: string; type?: string; autoComplete: string; inputMode?: "numeric" | "email" }) {
  return (
    <label>
      {label}
      <input name={name} type={type} autoComplete={autoComplete} inputMode={inputMode} spellCheck={false} autoCapitalize="none" defaultValue="" />
    </label>
  );
}

const TITLES: Record<SetupForm, string> = { check: "Check", configure: "Configure", claim: "Claim" };

function Region({ form, answer, children }: { form: SetupForm; answer: Answer | null; children: React.ReactNode }) {
  const id = `setup-${form}`;
  const mine = answer !== null && answer.form === form ? answer : null;
  return (
    <section aria-labelledby={id} className="stack">
      <h2 id={id}>{TITLES[form]}</h2>
      {children}
      {mine?.error ? (
        <p role="alert" className="error" data-refusal={mine.error}>
          {REFUSALS[mine.error]}
          {mine.pending ? (
            <>
              {" "}
              Pending: {mine.pending.join(", ")}.
            </>
          ) : null}
        </p>
      ) : null}
      {mine?.done ? <Report done={mine.done} /> : null}
    </section>
  );
}

function Report({ done }: { done: Step[] }) {
  return (
    <>
      <p role="status" className="notice" data-result="ok">
        {done.length === STEPS.length ? "Everything is in place." : "Done. What is still missing is listed below."}
      </p>
      <ul aria-label="Setup report">
        {STEPS.map((step) => {
          const state = done.includes(step) ? "done" : "missing";
          return (
            <li key={step} data-step={step} data-state={state}>
              {STEP_LABELS[step]}: {state}
            </li>
          );
        })}
      </ul>
    </>
  );
}
