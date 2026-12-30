import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { AuthForm } from "@/components/auth-form";
import { pageAnswers } from "@/lib/form-answer";
import { settingsPage } from "@/lib/workspaces";
import { deleteWorkspace, renameWorkspace } from "../../actions";
import { workspaceForms as forms } from "../forms";
import { loadWorkspace, workspaceMetadata } from "../load";
import { WorkspaceShell } from "../shell";

export async function generateMetadata({ params }: PageProps<"/w/[wid]/settings">): Promise<Metadata> {
  return workspaceMetadata((await params).wid);
}

// The owner's page: a client gets the 404 (spec #299 D13), and the database refuses them as well.
export default async function SettingsPage({ params, searchParams }: PageProps<"/w/[wid]/settings">) {
  const { wid } = await params;
  const { name, owner } = await loadWorkspace(wid, settingsPage);
  if (!owner) notFound();
  const answers = pageAnswers(await searchParams, [forms.renameWorkspace, forms.deleteWorkspace]);
  const hidden = <input type="hidden" name="workspace_id" value={wid} />;

  return (
    <WorkspaceShell wid={wid} name={name} owner current="settings" answer={answers.top}>
      <section aria-labelledby="workspace-settings" className="card">
        <h2 id="workspace-settings">Workspace settings</h2>
        <AuthForm
          action={renameWorkspace}
          initialState={answers.form(forms.renameWorkspace)}
          submitLabel="Rename workspace"
          primary
        >
          {hidden}
          <label>
            Workspace name
            <input name="name" required defaultValue={name} autoComplete="off" />
          </label>
        </AuthForm>
        <AuthForm
          action={deleteWorkspace}
          initialState={answers.form(forms.deleteWorkspace)}
          submitLabel="Delete workspace"
          confirm={
            <>
              <p>
                Delete {name}, with all its projects, files, decisions, members and invitations? This can&apos;t be
                undone.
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
    </WorkspaceShell>
  );
}
