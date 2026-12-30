import type { Metadata } from "next";
import { cookies, headers } from "next/headers";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { AuthForm } from "@/components/auth-form";
import { LogOut } from "@/components/log-out";
import { PageAnswer } from "@/components/page-answer";
import { pageAnswers } from "@/lib/form-answer";
import { isHttps } from "@/lib/http";
import { inviteLink, newInviteCookieName, newInviteToken, siteOrigin } from "@/lib/invites";
import { createClient } from "@/lib/supabase/server";
import { redirectIfUnavailable } from "@/lib/supabase/unavailable";
import { pageTitle, workspaceRow } from "@/lib/workspace-rows";
import { isUuid, projectPage, workspacePage } from "@/lib/workspaces";
import {
  createProject,
  deleteWorkspace,
  inviteClient,
  leaveWorkspace,
  removeMember,
  renameProject,
  renameWorkspace,
  resendInvitation,
  revokeInvitation,
  setProjectStatus,
} from "../actions";
import { workspaceForms as forms } from "./forms";

export async function generateMetadata({ params }: PageProps<"/w/[wid]">): Promise<Metadata> {
  const { wid } = await params;
  return { title: pageTitle(isUuid(wid) ? (await workspaceRow(wid)).data?.name : undefined) };
}

type Project = { id: string; name: string; status: "active" | "archived" };
type Member = { userId: string; role: "owner" | "client"; name: string; email?: string };
type Invitation = { id: string; email: string; expires_at: string };

// One workspace: its projects and members. Everything shown comes through RLS as the signed-in
// user (ADR 0004): a workspace they don't belong to looks the same as one that doesn't exist,
// a 404 (threat model T1). Owners see members' emails through list_workspace_members; clients see
// co-members' display names only (decision D3).
export default async function WorkspacePage({ params, searchParams }: PageProps<"/w/[wid]">) {
  const { wid } = await params;
  if (!isUuid(wid)) notFound();
  const page = workspacePage(wid);
  const supabase = await createClient();
  const { data: auth, error: claimsError } = await supabase.auth.getClaims();
  redirectIfUnavailable("workspace claims", claimsError);
  if (!auth?.claims?.sub) redirect(`/login?${new URLSearchParams({ next: page })}`);
  const uid = auth.claims.sub;
  const query = await searchParams;

  const [workspace, membership, projects] = await Promise.all([
    workspaceRow(wid),
    supabase.from("workspace_members").select("role").eq("workspace_id", wid).eq("user_id", uid).maybeSingle(),
    supabase.from("projects").select("id, name, status").eq("workspace_id", wid).order("created_at").order("id"),
  ]);
  for (const result of [workspace, membership, projects]) redirectIfUnavailable("workspace page", result.error, result.status);
  const loadError = workspace.error ?? membership.error ?? projects.error;
  if (loadError) throw new Error(`workspace page failed: code=${loadError.code}`);
  if (!workspace.data || !membership.data) notFound();
  const owner = membership.data.role === "owner";
  const [members, invitations] = await Promise.all([
    loadMembers(supabase, wid, owner),
    owner ? loadInvitations(supabase, wid) : Promise.resolve([]),
  ]);
  // The link of an invitation just made here (inviteClient's cookie), to copy (ADR 0024 section 4).
  const origin = siteOrigin();
  const secure = isHttps(await headers());
  const newToken = owner ? newInviteToken((await cookies()).get(newInviteCookieName(secure))?.value, wid) : null;
  const newLink = origin && newToken ? inviteLink(origin, newToken) : null;
  const list = (projects.data ?? []) as Project[];
  const active = list.filter((p) => p.status === "active");
  const archived = list.filter((p) => p.status === "archived");
  // The forms this page shows, by their answers' key (ADR 0025). A message for any other form (one
  // that is gone, such as a member already removed, or one this user doesn't get) shows at the top.
  const answers = pageAnswers(
    query,
    owner
      ? [
          forms.createProject,
          ...active.flatMap((p) => [forms.rename(p.id), forms.status(p.id)]),
          ...archived.map((p) => forms.status(p.id)),
          ...(members ?? []).filter((m) => m.userId !== uid).map((m) => forms.member(m.userId)),
          forms.invite,
          forms.renameWorkspace,
          forms.deleteWorkspace,
          ...(invitations ?? []).flatMap((i) => [forms.invitation(i.id), forms.resend(i.id)]),
        ]
      : [forms.leave],
  );
  const hidden = <input type="hidden" name="workspace_id" value={wid} />;

  return (
    <main className="narrow">
      <p>
        <Link href="/w">All workspaces</Link>
      </p>
      <h1>{workspace.data.name}</h1>
      <p>You are {owner ? "an owner" : "a client"} of this workspace.</p>
      <PageAnswer answer={answers.top} />
      {newLink ? (
        <p>
          <label>
            Invite link
            <input readOnly value={newLink} className="wide" />
          </label>
        </p>
      ) : null}

      <section aria-labelledby="projects">
        <h2 id="projects">Projects</h2>
        {active.length === 0 ? <p>No projects yet.</p> : null}
        <ul aria-label="Projects" className="items">
          {active.map((p) => (
            <li key={p.id} aria-label={p.name}>
              <strong>
                <Link href={projectPage(wid, p.id)}>{p.name}</Link>
              </strong>
              {owner ? (
                <>
                  <AuthForm
                    action={renameProject}
                    initialState={answers.form(forms.rename(p.id))}
                    submitLabel="Rename"
                  >
                    {hidden}
                    <input type="hidden" name="project_id" value={p.id} />
                    <label>
                      New name
                      <input name="name" required defaultValue={p.name} autoComplete="off" />
                    </label>
                  </AuthForm>
                  <AuthForm
                    action={setProjectStatus}
                    initialState={answers.form(forms.status(p.id))}
                    submitLabel="Archive"
                  >
                    {hidden}
                    <input type="hidden" name="project_id" value={p.id} />
                    <input type="hidden" name="status" value="archived" />
                  </AuthForm>
                </>
              ) : null}
            </li>
          ))}
        </ul>
        {archived.length > 0 ? (
          <>
            <h3>Archived</h3>
            <ul aria-label="Archived projects" className="items">
              {archived.map((p) => (
                <li key={p.id} aria-label={p.name}>
                  <strong>
                    <Link href={projectPage(wid, p.id)}>{p.name}</Link>
                  </strong>{" "}
                  (archived)
                  {owner ? (
                    <AuthForm
                      action={setProjectStatus}
                      initialState={answers.form(forms.status(p.id))}
                      submitLabel="Restore"
                    >
                      {hidden}
                      <input type="hidden" name="project_id" value={p.id} />
                      <input type="hidden" name="status" value="active" />
                    </AuthForm>
                  ) : null}
                </li>
              ))}
            </ul>
          </>
        ) : null}
        {owner ? (
          <>
            <h3>New project</h3>
            <AuthForm
              action={createProject}
              initialState={answers.form(forms.createProject)}
              submitLabel="Create project"
              primary
            >
              {hidden}
              <label>
                Project name
                <input name="name" required autoComplete="off" />
              </label>
            </AuthForm>
          </>
        ) : null}
      </section>

      <section aria-labelledby="members">
        <h2 id="members">Members</h2>
        {members === null ? (
          <p role="alert" className="error">
            The member list could not be loaded. Reload the page to try again.
          </p>
        ) : (
          <ul aria-label="Members" className="items">
            {members.map((m) => (
              <li key={m.userId} aria-label={m.email ?? (m.name || "A member with no display name yet")}>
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
          </ul>
        )}
        {owner ? (
          <>
            <h3>Invite a client</h3>
            <p>
              A new address gets an email with a link to join. An address that already has an account gets no email:
              copy the link shown after you invite and send it yourself. An invitation works once and lasts 7 days; the
              email&apos;s sign-in button works only for a short while, then the person uses &quot;Forgot your
              password?&quot; first.
            </p>
            <AuthForm action={inviteClient} initialState={answers.form(forms.invite)} submitLabel="Send invitation">
              {hidden}
              <label>
                Client&apos;s email
                <input name="email" type="email" required maxLength={254} autoComplete="off" />
              </label>
            </AuthForm>
            <h3>Open invitations</h3>
            {invitations === null ? (
              <p role="alert" className="error">
                The invitations could not be loaded. Reload the page to try again.
              </p>
            ) : invitations.length === 0 ? (
              <p>No open invitations.</p>
            ) : (
              <ul aria-label="Open invitations" className="items">
                {invitations.map((i) => (
                  <li key={i.id} aria-label={i.email}>
                    <strong>{i.email}</strong>{" "}
                    {new Date(i.expires_at) > new Date() ? `· expires ${i.expires_at.slice(0, 10)}` : "· expired"}
                    <AuthForm
                      action={resendInvitation}
                      initialState={answers.form(forms.resend(i.id))}
                      submitLabel="Send again"
                    >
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
              </ul>
            )}
          </>
        ) : (
          <AuthForm
            action={leaveWorkspace}
            initialState={answers.form(forms.leave)}
            submitLabel="Leave workspace"
            confirm={`Leave ${workspace.data.name}? You lose access at once. This can't be undone; you would need a new invitation.`}
          >
            {hidden}
          </AuthForm>
        )}
      </section>

      {owner ? (
        <section aria-labelledby="workspace-settings">
          <h2 id="workspace-settings">Workspace settings</h2>
          <AuthForm
            action={renameWorkspace}
            initialState={answers.form(forms.renameWorkspace)}
            submitLabel="Rename workspace"
          >
            {hidden}
            <label>
              Workspace name
              <input name="name" required defaultValue={workspace.data.name} autoComplete="off" />
            </label>
          </AuthForm>
          <AuthForm
            action={deleteWorkspace}
            initialState={answers.form(forms.deleteWorkspace)}
            submitLabel="Delete workspace"
            confirm={
              <>
                <p>
                  Delete {workspace.data.name}, with all its projects, files, decisions, members and invitations? This
                  can&apos;t be undone.
                </p>
                <label>
                  Type the workspace name to delete it
                  <input name="name" required autoComplete="off" />
                </label>
              </>
            }
          >
            {hidden}
          </AuthForm>
        </section>
      ) : null}
      <LogOut />
    </main>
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

// Owners: every member with their email (list_workspace_members, owner-only). Clients: memberships
// and co-members' profiles through RLS, display names only. null when a query failed.
async function loadMembers(
  supabase: Awaited<ReturnType<typeof createClient>>,
  workspaceId: string,
  owner: boolean,
): Promise<Member[] | null> {
  if (owner) {
    const { data, error } = await supabase.rpc("list_workspace_members", { p_workspace_id: workspaceId });
    if (error) {
      console.warn(`member list failed: code=${error.code}`);
      return null;
    }
    return (data as { user_id: string; role: Member["role"]; display_name: string; email: string }[]).map((m) => ({
      userId: m.user_id,
      role: m.role,
      name: m.display_name,
      email: m.email,
    }));
  }
  const rows = await supabase
    .from("workspace_members")
    .select("user_id, role")
    .eq("workspace_id", workspaceId)
    .order("created_at")
    .order("user_id");
  if (rows.error) {
    console.warn(`member list failed: code=${rows.error.code}`);
    return null;
  }
  const ids = rows.data.map((m) => m.user_id as string);
  const profiles = await supabase.from("profiles").select("id, display_name").in("id", ids);
  if (profiles.error) {
    console.warn(`member profiles failed: code=${profiles.error.code}`);
    return null;
  }
  const names = new Map(profiles.data.map((p) => [p.id as string, (p.display_name as string | null) ?? ""]));
  return rows.data.map((m) => ({ userId: m.user_id as string, role: m.role as Member["role"], name: names.get(m.user_id) ?? "" }));
}
