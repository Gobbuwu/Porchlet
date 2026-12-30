import type { Metadata } from "next";
import { cookies, headers } from "next/headers";
import { AuthForm } from "@/components/auth-form";
import { List, NoList } from "@/components/moves/list";
import { pageAnswers } from "@/lib/form-answer";
import { isHttps } from "@/lib/http";
import { inviteLink, newInviteCookieName, newInviteToken, siteOrigin } from "@/lib/invites";
import type { createClient } from "@/lib/supabase/server";
import { peoplePage } from "@/lib/workspaces";
import { inviteClient, leaveWorkspace, removeMember, resendInvitation, revokeInvitation } from "../../actions";
import { workspaceForms as forms } from "../forms";
import { loadWorkspace, workspaceMetadata } from "../load";
import { loadMembers } from "../members";
import { WorkspaceShell } from "../shell";

export async function generateMetadata({ params }: PageProps<"/w/[wid]/people">): Promise<Metadata> {
  return workspaceMetadata((await params).wid);
}

type Invitation = { id: string; email: string; expires_at: string };

// Members, and for an owner the invitations. Owners see members' emails through
// list_workspace_members; clients see co-members' display names only (decision D3).
export default async function PeoplePage({ params, searchParams }: PageProps<"/w/[wid]/people">) {
  const { wid } = await params;
  const { supabase, uid, name, owner } = await loadWorkspace(wid, peoplePage);
  const query = await searchParams;
  const [members, invitations] = await Promise.all([
    loadMembers(supabase, wid, owner),
    owner ? loadInvitations(supabase, wid) : Promise.resolve([]),
  ]);
  // The link of an invitation just made here (inviteClient's cookie), to copy (ADR 0024 section 4).
  const origin = siteOrigin();
  const secure = isHttps(await headers());
  const newToken = owner ? newInviteToken((await cookies()).get(newInviteCookieName(secure))?.value, wid) : null;
  const newLink = origin && newToken ? inviteLink(origin, newToken) : null;
  // The forms this page shows, by their answers' key (ADR 0025). A message for any other form (one
  // that is gone, such as a member already removed, or one this user doesn't get) shows at the top.
  const answers = pageAnswers(
    query,
    owner
      ? [
          ...(members ?? []).filter((m) => m.userId !== uid).map((m) => forms.member(m.userId)),
          forms.invite,
          ...(invitations ?? []).flatMap((i) => [forms.invitation(i.id), forms.resend(i.id)]),
        ]
      : [forms.leave],
  );
  const hidden = <input type="hidden" name="workspace_id" value={wid} />;

  return (
    <WorkspaceShell wid={wid} name={name} owner={owner} current="people" answer={answers.top}>
      {newLink ? (
        <p>
          <label>
            Invite link
            <input readOnly value={newLink} className="wide" />
          </label>
        </p>
      ) : null}
      <section aria-labelledby="members">
        <h2 id="members">Members</h2>
        {members === null ? (
          <p role="alert" className="error">
            The member list could not be loaded. Reload the page to try again.
          </p>
        ) : (
          <List id={`members:${wid}`} label="Members" className="cards">
            {members.map((m) => (
              <li key={m.userId} data-id={m.userId} aria-label={m.email ?? (m.name || "A member with no display name yet")}>
                {m.email ? (
                  <>
                    <strong>{m.email}</strong>
                    {m.name ? ` (${m.name})` : null}
                  </>
                ) : (
                  <strong>{m.name || "A member with no display name yet"}</strong>
                )}{" "}
                · {m.role}
                {m.userId === uid ? " · you" : null}
                {owner && m.userId !== uid ? (
                  <AuthForm
                    action={removeMember}
                    initialState={answers.form(forms.member(m.userId))}
                    submitLabel="Remove from workspace"
                    confirm={`Remove ${m.email ?? (m.name || "this member")}? They lose access at once. This can't be undone; they would need a new invitation.`}
                  >
                    {hidden}
                    <input type="hidden" name="user_id" value={m.userId} />
                  </AuthForm>
                ) : null}
              </li>
            ))}
          </List>
        )}
        {owner ? (
          <>
            <div className="card">
              <h3>Invite a client</h3>
              <p>
                A new address gets an email with a link to join. An address that already has an account gets no email:
                copy the link shown after you invite and send it yourself. An invitation works once and lasts 7 days;
                the email&apos;s sign-in button works only for a short while, then the person uses &quot;Forgot your
                password?&quot; first.
              </p>
              <AuthForm action={inviteClient} initialState={answers.form(forms.invite)} submitLabel="Send invitation" primary>
                {hidden}
                <label>
                  Client&apos;s email
                  <input name="email" type="email" required maxLength={254} autoComplete="off" />
                </label>
              </AuthForm>
            </div>
            <h3>Open invitations</h3>
            {invitations === null ? (
              <p role="alert" className="error">
                The invitations could not be loaded. Reload the page to try again.
              </p>
            ) : invitations.length === 0 ? (
              <>
                <NoList id={`invitations:${wid}`} />
                <p>No open invitations.</p>
              </>
            ) : (
              <List id={`invitations:${wid}`} label="Open invitations" className="cards">
                {invitations.map((i) => (
                  <li key={i.id} data-id={i.id} aria-label={i.email}>
                    <strong>{i.email}</strong>{" "}
                    {new Date(i.expires_at) > new Date() ? `· expires ${i.expires_at.slice(0, 10)}` : "· expired"}
                    <AuthForm action={resendInvitation} initialState={answers.form(forms.resend(i.id))} submitLabel="Send again">
                      {hidden}
                      <input type="hidden" name="invitation_id" value={i.id} />
                    </AuthForm>
                    <AuthForm
                      action={revokeInvitation}
                      initialState={answers.form(forms.invitation(i.id))}
                      submitLabel="Withdraw invitation"
                      confirm={`Withdraw the invitation for ${i.email}? Its link stops working. This can't be undone.`}
                    >
                      {hidden}
                      <input type="hidden" name="invitation_id" value={i.id} />
                    </AuthForm>
                  </li>
                ))}
              </List>
            )}
          </>
        ) : (
          <AuthForm
            action={leaveWorkspace}
            initialState={answers.form(forms.leave)}
            submitLabel="Leave workspace"
            confirm={`Leave ${name}? You lose access at once. This can't be undone; you would need a new invitation.`}
          >
            {hidden}
          </AuthForm>
        )}
      </section>
    </WorkspaceShell>
  );
}

// An owner's invitations not yet accepted, expired ones included (they hold no pending slot, and
// withdrawing them tidies the list). Columns are named: token_hash isn't readable (PR 1).
// null when the query failed.
async function loadInvitations(
  supabase: Awaited<ReturnType<typeof createClient>>,
  workspaceId: string,
): Promise<Invitation[] | null> {
  const { data, error } = await supabase
    .from("invitations")
    .select("id, email, expires_at")
    .eq("workspace_id", workspaceId)
    .is("accepted_at", null)
    .order("created_at")
    .order("id");
  if (error) {
    console.warn(`invitation list failed: code=${error.code}`);
    return null;
  }
  return data as Invitation[];
}
