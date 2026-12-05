import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { AuthForm } from "@/components/auth-form";
import { FileField } from "@/components/file-field";
import { PageAnswer } from "@/components/page-answer";
import { type FileState, fileStatus } from "@/lib/files";
import { pageAnswers } from "@/lib/form-answer";
import { createClient } from "@/lib/supabase/server";
import { fileDownload, isUuid, projectPage, workspacePage } from "@/lib/workspaces";
import { deleteFile, uploadFile } from "../../../actions";
import { projectForms as forms } from "./forms";

export const metadata: Metadata = { title: "Project · Porchlet" };

type FileRow = {
  id: string;
  name: string;
  kind: "deliverable" | "upload";
  size_bytes: number;
  state: FileState;
  created_at: string;
  uploaded_by: string;
};

// One project: its files, and the upload form while it is active (issue #60, ADR 0036). Everything
// comes through RLS as the signed-in member (ADR 0004): a project of a workspace they aren't in
// looks the same as one that doesn't exist, a 404 (threat model T1). Owners' files are
// deliverables, clients' are uploads; every member of the workspace sees and downloads both. The
// owner, and the uploader for their own files, get a Delete button (issue #62), archived projects
// too; start_delete decides again, so the button is only a hint.
export default async function ProjectPage({ params, searchParams }: PageProps<"/w/[wid]/p/[pid]">) {
  const { wid, pid } = await params;
  if (!isUuid(wid) || !isUuid(pid)) notFound();
  const page = projectPage(wid, pid);
  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getClaims();
  if (!auth?.claims?.sub) redirect(`/login?${new URLSearchParams({ next: page })}`);
  const uid = auth.claims.sub;
  const query = await searchParams;

  const [workspace, membership, project, list] = await Promise.all([
    supabase.from("workspaces").select("id, name").eq("id", wid).maybeSingle(),
    supabase.from("workspace_members").select("role").eq("workspace_id", wid).eq("user_id", uid).maybeSingle(),
    supabase.from("projects").select("id, name, status").eq("id", pid).eq("workspace_id", wid).maybeSingle(),
    loadFiles(supabase, wid, pid),
  ]);
  const loadError = workspace.error ?? membership.error ?? project.error;
  if (loadError) throw new Error(`project page failed: code=${loadError.code}`);
  if (!workspace.data || !membership.data || !project.data) notFound();
  const active = project.data.status === "active";
  const owner = membership.data.role === "owner";
  const deletable = list.filter((f) => owner || f.uploaded_by === uid);
  // A message for a file that is gone (just deleted) shows at the top (ADR 0025).
  const answers = pageAnswers(query, [...(active ? [forms.upload] : []), ...deletable.map((f) => forms.file(f.id))]);
  const canDelete = new Set(deletable.map((f) => f.id));

  return (
    <main className="narrow">
      <p>
        <Link href={workspacePage(wid)}>{workspace.data.name}</Link>
      </p>
      <h1>{project.data.name}</h1>
      {active ? null : <p>This project is archived: its files stay available, and no files can be added.</p>}
      <PageAnswer answer={answers.top} />

      <section aria-labelledby="files">
        <h2 id="files">Files</h2>
        {list.length === 0 ? <p>No files yet.</p> : null}
        <ul aria-label="Files" className="items">
          {list.map((f) => (
            <li key={f.id} aria-label={f.name}>
              <strong>{f.name}</strong> · {formatSize(f.size_bytes)} ·{" "}
              {f.kind === "deliverable" ? "deliverable" : "from a client"}
              {f.status === null ? (
                <>
                  {" "}
                  · <a href={fileDownload(f.id)}>Download</a>
                </>
              ) : (
                <> · {f.status}</>
              )}
              {canDelete.has(f.id) ? (
                <AuthForm action={deleteFile} initialState={answers.form(forms.file(f.id))} submitLabel="Delete">
                  <input type="hidden" name="workspace_id" value={wid} />
                  <input type="hidden" name="project_id" value={pid} />
                  <input type="hidden" name="file_id" value={f.id} />
                </AuthForm>
              ) : null}
            </li>
          ))}
        </ul>
        {active ? (
          <>
            <h3>Add a file</h3>
            <p>
              Files up to 4 MB: PDF, Office or OpenDocument, text, CSV, PNG, JPEG, WebP, GIF, MP3, MP4 or ZIP.
              A workspace holds up to 200 MB, and each person can upload 30 files an hour. Everyone in this
              workspace can download them.
            </p>
            <AuthForm action={uploadFile} initialState={answers.form(forms.upload)} submitLabel="Upload file">
              <input type="hidden" name="workspace_id" value={wid} />
              <input type="hidden" name="project_id" value={pid} />
              <FileField />
            </AuthForm>
          </>
        ) : null}
      </section>
    </main>
  );
}

// The project's files, each with how it shows when it can't be downloaded (fileStatus, which reads
// the clock, so it runs here rather than in the render).
async function loadFiles(
  supabase: Awaited<ReturnType<typeof createClient>>,
  workspaceId: string,
  projectId: string,
): Promise<(FileRow & { status: string | null })[]> {
  const { data, error } = await supabase
    .from("files")
    .select("id, name, kind, size_bytes, state, created_at, uploaded_by")
    .eq("project_id", projectId)
    .eq("workspace_id", workspaceId)
    .order("created_at")
    .order("id");
  if (error) throw new Error(`project page failed: code=${error.code}`);
  const now = Date.now();
  return (data as FileRow[]).map((f) => ({ ...f, status: fileStatus(f.state, f.created_at, now) }));
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
