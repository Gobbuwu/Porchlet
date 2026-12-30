import type { Metadata } from "next";
import Link from "next/link";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { LogOut } from "@/components/log-out";
import { PageAnswer } from "@/components/page-answer";
import { decodePending, enrolCookieName } from "@/lib/auth/mfa-enrol";
import { pageAnswers } from "@/lib/form-answer";
import { formatTime } from "@/lib/format-time";
import { isHttps } from "@/lib/http";
import { createClient } from "@/lib/supabase/server";
import { redirectIfUnavailable } from "@/lib/supabase/unavailable";
import { PasswordField } from "@/components/fields";
import { cancelEnrol, confirmEnrol, deleteAccount, endOtherSessions, removeFactor, saveDisplayName, startEnrol } from "./actions";
import { ALL_SESSIONS, NAME_MAX, settingsForms } from "./forms";

export const metadata: Metadata = { title: "Settings · Porchlet" };

type Session = { id: string; signed_in_at: string; last_used_at: string; is_current: boolean };

const DEFAULT_NAME = "Authenticator";

// The signed-in user's account settings: the email, the way to change the password, the
// two-factor forms (ADR 0050, ADR 0054), the sessions (ADR 0069) and the delete-account form (ADR 0052). Every form is a plain form on a Server Action, so the page
// works without JavaScript (ADR 0018); an answer comes back as a redirect carrying a message code.
export default async function SettingsPage({ searchParams }: PageProps<"/settings">) {
  const supabase = await createClient();
  const { data, error: claimsError } = await supabase.auth.getClaims();
  redirectIfUnavailable("/settings claims", claimsError);
  // The proxy already sends signed-out visitors to /login; this is the second check.
  if (!data?.claims?.sub) redirect("/login?next=/settings");
  const email = typeof data.claims.email === "string" ? data.claims.email : "";
  const params = await searchParams;

  // Together, so the page waits for the slowest read and not for their sum (#307).
  const [listed, profile, sessions] = await Promise.all([
    supabase.auth.mfa.listFactors(),
    supabase.from("profiles").select("display_name").eq("id", data.claims.sub).maybeSingle(),
    supabase.rpc("list_sessions"),
  ]);
  redirectIfUnavailable("/settings factors", listed.error);
  if (listed.error) console.warn(`factor list failed: status=${listed.error.status} code=${listed.error.code}`);
  redirectIfUnavailable("/settings profile", profile.error, profile.status);
  if (profile.error) console.warn(`profile read failed: code=${profile.error.code}`);
  redirectIfUnavailable("/settings sessions", sessions.error, sessions.status);
  if (sessions.error) console.warn(`session list failed: code=${sessions.error.code}`);
  const signedInAt = (sessions.data ?? []) as Session[];
  const others = signedInAt.filter((s) => !s.is_current);
  const factors = listed.data?.totp ?? [];
  // The set-up in progress (the cookie), only while its factor is still the user's unconfirmed one:
  // a cookie left by someone else, or for a factor already confirmed or removed, is ignored.
  const secure = isHttps(await headers());
  const stored = decodePending((await cookies()).get(enrolCookieName(secure))?.value);
  const pending = stored && listed.data?.all.some((f) => f.id === stored.id && f.status === "unverified") ? stored : null;
  // The forms the page shows, so an answer for one that isn't there (a stale tab's) shows at the top.
  const answers = pageAnswers(params, [
    pending ? settingsForms.confirm : settingsForms.setup,
    ...factors.map((f) => settingsForms.factor(f.id)),
    settingsForms.displayName,
    settingsForms.sessions,
    settingsForms.deleteAccount,
  ]);

  return (
    <main className="sectioned">
      <h1>Settings</h1>
      <PageAnswer answer={answers.top} />
      <p>
        Signed in as <strong>{email}</strong>.
      </p>
      <p>
        <Link href="/reset">Change password</Link>
      </p>
      <p>
        <Link href="/w">Back to workspaces</Link>
      </p>
      <LogOut />

      <section aria-labelledby="display-name">
        <h2 id="display-name">Display name</h2>
        <p>People in your workspaces see this name. Clients never see each other&apos;s email addresses.</p>
        {profile.error ? (
          <p role="alert" className="error">
            Your display name could not be loaded. Reload the page to try again.
          </p>
        ) : (
          <form action={saveDisplayName} className="stack">
            <label>
              Display name
              <input name="display_name" defaultValue={profile.data?.display_name ?? ""} autoComplete="name" />
            </label>
            <PageAnswer answer={answers.form(settingsForms.displayName)} />
            <button type="submit">Save display name</button>
          </form>
        )}
      </section>

      <section aria-labelledby="two-factor">
        <h2 id="two-factor">Two-factor sign-in</h2>
        {listed.error ? (
          <p role="alert" className="error">
            Your authenticators could not be loaded. Reload the page to try again.
          </p>
        ) : factors.length === 0 ? (
          <p>
            Two-factor sign-in is off. With it on, logging in also asks for a 6-digit code from an authenticator app
            on your phone, and workspace owners need it to make changes.
          </p>
        ) : (
          <ul aria-label="Authenticators" className="items">
            {factors.map((f) => (
              <li key={f.id} aria-label={f.friendly_name ?? DEFAULT_NAME}>
                <strong>{f.friendly_name ?? DEFAULT_NAME}</strong>
                <form action={removeFactor} className="stack">
                  <input type="hidden" name="factor" value={f.id} />
                  <label>
                    Code from this authenticator
                    <input name="code" type="text" inputMode="numeric" autoComplete="off" pattern="[0-9]{6}" minLength={6} maxLength={6} required />
                  </label>
                  <PageAnswer answer={answers.form(settingsForms.factor(f.id))} />
                  <button type="submit">Remove</button>
                </form>
              </li>
            ))}
          </ul>
        )}

        {pending ? (
          <>
            <p>
              Scan this code with an authenticator app, or type the secret key into it. Then enter the 6-digit code the
              app shows.
            </p>
            {/* A data: image from Supabase Auth's QR code (src/lib/auth/mfa-enrol.ts); next/image has nothing to optimize. */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img className="qr" src={pending.qr} alt="QR code for your authenticator app" width={220} height={220} />
            <form action={confirmEnrol} className="stack">
              <label>
                Secret key
                <input value={pending.secret} readOnly spellCheck={false} autoComplete="off" />
              </label>
              <label>
                Code from your authenticator app
                <input name="code" type="text" inputMode="numeric" autoComplete="off" pattern="[0-9]{6}" minLength={6} maxLength={6} required />
              </label>
              <PageAnswer answer={answers.form(settingsForms.confirm)} />
              <button type="submit">Turn on</button>
            </form>
            <form action={cancelEnrol}>
              <button type="submit">Cancel</button>
            </form>
          </>
        ) : (
          <form action={startEnrol} className="stack">
            <label>
              Name of this authenticator
              <input name="name" defaultValue={freeName(factors.map((f) => f.friendly_name ?? ""))} required maxLength={NAME_MAX} autoComplete="off" />
            </label>
            <PasswordField label="Current password" name="current_password" autoComplete="current-password" />
            <PageAnswer answer={answers.form(settingsForms.setup)} />
            <button type="submit">{factors.length ? "Add another authenticator" : "Set up two-factor sign-in"}</button>
          </form>
        )}
      </section>

      <section aria-labelledby="sessions">
        <h2 id="sessions">Where you&apos;re signed in</h2>
        {sessions.error ? (
          <p role="alert" className="error">
            Your sessions could not be loaded. Reload the page to try again.
          </p>
        ) : (
          <ul aria-label="Sessions" className="items">
            {signedInAt.map((s) => (
              <li key={s.id}>
                {s.is_current ? <strong>This browser</strong> : "Another browser"}: signed in{" "}
                <time dateTime={s.signed_in_at}>{formatTime(s.signed_in_at)}</time>, last active{" "}
                <time dateTime={s.last_used_at}>{formatTime(s.last_used_at)}</time>
              </li>
            ))}
          </ul>
        )}
        {others.length ? (
          <form action={endOtherSessions} className="stack">
            <label>
              Session to end
              <select name="session" defaultValue={ALL_SESSIONS}>
                <option value={ALL_SESSIONS}>All other sessions</option>
                {others.map((s) => (
                  <option key={s.id} value={s.id}>
                    Signed in {formatTime(s.signed_in_at)}
                  </option>
                ))}
              </select>
            </label>
            <PasswordField label="Current password" name="current_password" autoComplete="current-password" />
            <PageAnswer answer={answers.form(settingsForms.sessions)} />
            <button type="submit">End session</button>
          </form>
        ) : (
          <PageAnswer answer={answers.form(settingsForms.sessions)} />
        )}
      </section>

      <section aria-labelledby="delete-account">
        <h2 id="delete-account">Delete account</h2>
        <p>
          Deleting your account ends all your sessions and removes you from every workspace, and can&apos;t be undone. Files
          you uploaded and decisions you made stay in the workspaces, shown as from a former member. If you own a
          workspace, delete it first.
        </p>
        <form action={deleteAccount} className="stack">
          <PasswordField label="Current password" name="current_password" autoComplete="current-password" />
          <PageAnswer answer={answers.form(settingsForms.deleteAccount)} />
          <button type="submit">Delete my account</button>
        </form>
      </section>
    </main>
  );
}

// "Authenticator", or "Authenticator 2", "Authenticator 3"... when that name is taken: the names of
// one user's factors are unique.
function freeName(taken: string[]): string {
  const used = new Set(taken);
  if (!used.has(DEFAULT_NAME)) return DEFAULT_NAME;
  for (let n = 2; ; n++) if (!used.has(`${DEFAULT_NAME} ${n}`)) return `${DEFAULT_NAME} ${n}`;
}
