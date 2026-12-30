import type { Metadata } from "next";
import Link from "next/link";
import { List, NoList } from "@/components/moves/list";
import { AuthForm } from "@/components/auth-form";
import { pageAnswers, type FormAnswer } from "@/lib/form-answer";
import { redirectIfUnavailable } from "@/lib/supabase/unavailable";
import { fileDownload, projectPage, workspacePage } from "@/lib/workspaces";
import { createProject, renameProject, setProjectStatus } from "../actions";
import { workspaceForms as forms } from "./forms";
import { FramePicture } from "./frame-picture";
import { type Frame, loadFrames } from "./frames";
import { loadWorkspace, workspaceMetadata } from "./load";
import { loadMembers } from "./members";
import { WorkspaceShell } from "./shell";

export async function generateMetadata({ params }: PageProps<"/w/[wid]">): Promise<Metadata> {
  return workspaceMetadata((await params).wid);
}

type Project = { id: string; name: string; status: "active" | "archived" };

export default async function ProjectsPage({ params, searchParams }: PageProps<"/w/[wid]">) {
  const { wid } = await params;
  const { supabase, uid, name, owner } = await loadWorkspace(wid, workspacePage);
  const query = await searchParams;

  const [projects, members] = await Promise.all([
    supabase.from("projects").select("id, name, status").eq("workspace_id", wid).order("created_at").order("id"),
    loadMembers(supabase, wid, owner),
  ]);
  redirectIfUnavailable("workspace page", projects.error, projects.status);
  if (projects.error) throw new Error(`workspace page failed: code=${projects.error.code}`);
  const frameOf = await loadFrames(supabase, wid, uid, owner, members);
  const list = (projects.data ?? []) as Project[];
  const active = list.filter((p) => p.status === "active");
  const archived = list.filter((p) => p.status === "archived");
  // The forms this page shows, by their answers' key (ADR 0025).
  const answers = pageAnswers(
    query,
    owner
      ? [
          forms.createProject,
          ...active.flatMap((p) => [forms.rename(p.id), forms.status(p.id)]),
          ...archived.map((p) => forms.status(p.id)),
        ]
      : [],
  );
  const hidden = <input type="hidden" name="workspace_id" value={wid} />;

  return (
    <WorkspaceShell wid={wid} name={name} owner={owner} current="projects" answer={answers.top}>
      <section aria-labelledby="projects">
        <h2 id="projects">Projects</h2>
        {owner ? (
          <div className="new-project">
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
          </div>
        ) : null}
        {active.length === 0 ? <p>No projects yet.</p> : null}
        <List id={`projects:${wid}`} label="Projects" className="frames">
          {active.map((p) => (
            <li key={p.id} data-id={p.id} aria-label={p.name}>
              <ProjectFrame wid={wid} project={p} frame={frameOf(p.id)} />
              {owner ? (
                <Edit answers={[answers.form(forms.rename(p.id)), answers.form(forms.status(p.id))]}>
                  <AuthForm action={renameProject} initialState={answers.form(forms.rename(p.id))} submitLabel="Rename">
                    {hidden}
                    <input type="hidden" name="project_id" value={p.id} />
                    <label>
                      New name
                      <input name="name" required defaultValue={p.name} autoComplete="off" />
                    </label>
                  </AuthForm>
                  <AuthForm action={setProjectStatus} initialState={answers.form(forms.status(p.id))} submitLabel="Archive">
                    {hidden}
                    <input type="hidden" name="project_id" value={p.id} />
                    <input type="hidden" name="status" value="archived" />
                  </AuthForm>
                </Edit>
              ) : null}
            </li>
          ))}
        </List>
        {archived.length > 0 ? (
          <>
            <h3>Archived</h3>
            <List id={`archived:${wid}`} label="Archived projects" className="frames">
              {archived.map((p) => (
                <li key={p.id} data-id={p.id} aria-label={p.name}>
                  <ProjectFrame wid={wid} project={p} frame={frameOf(p.id)} />
                  {owner ? (
                    <AuthForm action={setProjectStatus} initialState={answers.form(forms.status(p.id))} submitLabel="Restore">
                      {hidden}
                      <input type="hidden" name="project_id" value={p.id} />
                      <input type="hidden" name="status" value="active" />
                    </AuthForm>
                  ) : null}
                </li>
              ))}
            </List>
          </>
        ) : (
          <NoList id={`archived:${wid}`} />
        )}
      </section>
    </WorkspaceShell>
  );
}

function ProjectFrame({ wid, project, frame }: { wid: string; project: Project; frame: Frame }) {
  return (
    <>
      <div className="frame">
        <div className="mat">
          {frame.shows === "picture" ? (
            <FramePicture src={fileDownload(frame.src)} alt={`Picture of ${frame.file}`} />
          ) : frame.shows === "cover" ? (
            <figure aria-label={`Cover of ${frame.file}`}>{frame.file}</figure>
          ) : (
            <span>Waiting for its first file</span>
          )}
        </div>
      </div>
      <h3>
        <Link href={projectPage(wid, project.id)}>{project.name}</Link>
      </h3>
      <p className="state">{project.status === "archived" ? "Archived" : frame.state}</p>
    </>
  );
}

// Renaming and archiving are rare, so they stay out of the frame until asked for. Open when one of
// them answered with a message, so a post without JavaScript shows it.
function Edit({ answers, children }: { answers: FormAnswer[]; children: React.ReactNode }) {
  return (
    <details open={answers.some((a) => a.error !== undefined) || undefined}>
      <summary>Edit project</summary>
      {children}
    </details>
  );
}
