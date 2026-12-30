import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { AuthForm } from "@/components/auth-form";
import { FileField } from "@/components/file-field";
import { LogOut } from "@/components/log-out";
import { PageAnswer } from "@/components/page-answer";
import { type FileState, fileStatus, IMAGE_TYPES } from "@/lib/files";
import { formatTime } from "@/lib/format-time";
import { type FormAnswer, pageAnswers } from "@/lib/form-answer";
import { createClient } from "@/lib/supabase/server";
import { redirectIfUnavailable } from "@/lib/supabase/unavailable";
import { pageTitle, projectRow, workspaceRow } from "@/lib/workspace-rows";
import { fileDownload, isUuid, projectPage, workspacePage } from "@/lib/workspaces";
import { addPreview, deleteFile, removePreview, setApproval, uploadFile } from "../../../actions";
import { projectForms as forms } from "./forms";

export async function generateMetadata({ params }: PageProps<"/w/[wid]/p/[pid]">): Promise<Metadata> {
  const { wid, pid } = await params;
  if (!isUuid(wid) || !isUuid(pid)) return { title: pageTitle(undefined) };
  const [workspace, project] = await Promise.all([workspaceRow(wid), projectRow(wid, pid)]);
  return { title: pageTitle(project.data?.name, workspace.data?.name) };
}

type FileRow = {
  id: string;
  name: string;
  kind: "deliverable" | "upload" | "preview" | "small";
  content_type: string;
  preview_of: string | null;
  size_bytes: number;
  state: FileState;
  created_at: string;
  // Null once the uploader deleted their account (ADR 0052).
  uploaded_by: string | null;
};

type Decision = {
  file_id: string;
  // Null once the client deleted their account (ADR 0052).
  client_id: string | null;
  decision: "approved" | "changes_requested";
  comment: string | null;
};

const DECISION_LABEL = { approved: "Approved", changes_requested: "Changes requested" } as const;

// One project: its files, and the upload form while it is active (issue #60, ADR 0036). Everything
// comes through RLS as the signed-in member (ADR 0004): a project of a workspace they aren't in
// looks the same as one that doesn't exist, a 404 (threat model T1). Owners' files are
// deliverables, clients' are uploads; every member of the workspace sees and downloads both. The
// owner, and the uploader for their own files, get a Delete button (issue #62), archived projects
// too; start_delete decides again, so the button is only a hint. On a stored deliverable of an
// active project a client gets the approve / request changes form (issue #63); every member sees
// each client's current decision, by email for an owner (the only one who gets emails, decision
// D3) and by display name for a client. set_approval decides again.
export default async function ProjectPage({ params, searchParams }: PageProps<"/w/[wid]/p/[pid]">) {
  const { wid, pid } = await params;
  if (!isUuid(wid) || !isUuid(pid)) notFound();
  const page = projectPage(wid, pid);
  const supabase = await createClient();
  const { data: auth, error: claimsError } = await supabase.auth.getClaims();
  redirectIfUnavailable("project claims", claimsError);
  if (!auth?.claims?.sub) redirect(`/login?${new URLSearchParams({ next: page })}`);
  const uid = auth.claims.sub;
  const query = await searchParams;

  const [workspace, membership, project, rows] = await Promise.all([
    workspaceRow(wid),
    supabase.from("workspace_members").select("role").eq("workspace_id", wid).eq("user_id", uid).maybeSingle(),
    projectRow(wid, pid),
    loadFiles(supabase, wid, pid),
  ]);
  for (const result of [workspace, membership, project]) redirectIfUnavailable("project page", result.error, result.status);
  const loadError = workspace.error ?? membership.error ?? project.error;
  if (loadError) throw new Error(`project page failed: code=${loadError.code}`);
  if (!workspace.data || !membership.data || !project.data) notFound();
  // A picture is not a file of the project to anyone (ADR 0074): it shows as its deliverable.
  const list = rows.filter((f) => f.preview_of === null);
  const previews = new Map(rows.filter((f) => f.kind === "preview").map((f) => [f.preview_of, f]));
  const active = project.data.status === "active";
  const owner = membership.data.role === "owner";
  // A null uploader (a former member) is nobody's own file: only the owner can delete it.
  const deletable = list.filter((f) => owner || (f.uploaded_by !== null && f.uploaded_by === uid));
  const decidable = active && !owner ? list.filter((f) => f.kind === "deliverable" && f.state === "stored") : [];
  const { byFile, names } = await loadDecisions(supabase, wid, owner, list);
  // A message for a file that is gone (just deleted) shows at the top (ADR 0025).
  const answers = pageAnswers(query, [
    ...(active ? [forms.upload] : []),
    ...deletable.map((f) => forms.file(f.id)),
    ...(owner ? list.filter((f) => hasPreviewForm(f, previews.get(f.id), active)).map((f) => forms.preview(f.id)) : []),
    ...decidable.map((f) => forms.approval(f.id)),
  ]);
  // A null uploader is already shown as a former member. Names follow the decisions' rule: emails for
  // an owner, display names for a client, and the role when there is no name.
  const uploader = (f: FileRow) =>
    f.uploaded_by === uid
      ? "you"
      : (f.uploaded_by !== null && names.get(f.uploaded_by)) || (f.kind === "deliverable" ? "an owner" : "a client");
  const canDelete = new Set(deletable.map((f) => f.id));
  const canDecide = new Set(decidable.map((f) => f.id));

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
              {f.kind === "deliverable" ? "deliverable" : f.uploaded_by === null ? "from a former member" : "from a client"} · uploaded{" "}
              <time dateTime={f.created_at}>{formatTime(f.created_at)}</time> {f.uploaded_by === null ? null : <>by {uploader(f)} </>}
              {f.status === null ? (
                <>
                  · <a href={fileDownload(f.id)}>Download</a>
                </>
              ) : (
                <>· {f.status}</>
              )}
              {f.kind === "deliverable" ? <Picture file={f} preview={previews.get(f.id)} /> : null}
              {owner && hasPreviewForm(f, previews.get(f.id), active) ? (
                <PreviewForm
                  wid={wid}
                  pid={pid}
                  file={f}
                  preview={previews.get(f.id)}
                  answer={answers.form(forms.preview(f.id))}
                />
              ) : null}
              {f.kind === "deliverable" ? (
                <Decisions
                  rows={byFile.get(f.id) ?? []}
                  uid={uid}
                  names={names}
                />
              ) : null}
              {canDecide.has(f.id) ? (
                <AuthForm
                  action={setApproval}
                  initialState={answers.form(forms.approval(f.id))}
                  submitLabel="Approve"
                  primary
                  choices={[
                    { label: "Approve", name: "decision", value: "approved" },
                    { label: "Request changes", name: "decision", value: "changes_requested" },
                  ]}
                >
                  <input type="hidden" name="workspace_id" value={wid} />
                  <input type="hidden" name="project_id" value={pid} />
                  <input type="hidden" name="file_id" value={f.id} />
                  <label>
                    Comment (optional)
                    <textarea name="comment" rows={2} />
                  </label>
                </AuthForm>
              ) : null}
              {canDelete.has(f.id) ? (
                <AuthForm
                  action={deleteFile}
                  initialState={answers.form(forms.file(f.id))}
                  submitLabel="Delete"
                  confirm={`Delete ${f.name}${f.kind === "deliverable" ? " and the decisions on it" : ""}? This can't be undone.`}
                >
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
            <AuthForm action={uploadFile} initialState={answers.form(forms.upload)} submitLabel="Upload file" primary={owner}>
              <input type="hidden" name="workspace_id" value={wid} />
              <input type="hidden" name="project_id" value={pid} />
              <FileField withSmallCopy={owner} />
            </AuthForm>
          </>
        ) : null}
      </section>
      <LogOut />
    </main>
  );
}

// The file itself when it is an image, else its preview picture, else its cover (ADR 0074). Every
// address is the download route's, which decides again who may read it.
function Picture({ file, preview }: { file: FileRow; preview: FileRow | undefined }) {
  const shown = IMAGE_TYPES.includes(file.content_type) ? file : preview;
  if (shown?.state === "stored") {
    return (
      <div className="picture">
        {/* next/image would fetch through the optimizer, without the member's session. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={fileDownload(shown.id)} alt={`Picture of ${file.name}`} loading="lazy" />
      </div>
    );
  }
  return (
    <figure className="picture cover" aria-label={`Cover of ${file.name}`}>
      <span className="cover-name">{file.name}</span>
      <span>
        {TYPE_NAMES[file.content_type] ?? "File"} · {formatSize(file.size_bytes)}
      </span>
    </figure>
  );
}

const TYPE_NAMES: Record<string, string> = {
  "application/pdf": "PDF",
  "text/plain": "Text",
  "text/csv": "CSV",
  "application/msword": "Word",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "Word",
  "application/vnd.ms-excel": "Excel",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "Excel",
  "application/vnd.ms-powerpoint": "PowerPoint",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": "PowerPoint",
  "application/vnd.oasis.opendocument.text": "OpenDocument text",
  "application/vnd.oasis.opendocument.spreadsheet": "OpenDocument spreadsheet",
  "application/vnd.oasis.opendocument.presentation": "OpenDocument presentation",
  "application/zip": "ZIP",
  "audio/mpeg": "MP3",
  "video/mp4": "MP4",
  "image/png": "Image",
  "image/jpeg": "Image",
  "image/webp": "Image",
  "image/gif": "Image",
};

// A deliverable that can't show itself has one while there is a picture to remove, or room to add one.
function hasPreviewForm(file: FileRow, preview: FileRow | undefined, active: boolean): boolean {
  if (file.kind !== "deliverable" || IMAGE_TYPES.includes(file.content_type)) return false;
  return preview !== undefined || (active && file.state === "stored");
}

// An owner's preview picture for one file: add it, or remove the one there is (replacing is both).
function PreviewForm({
  wid,
  pid,
  file,
  preview,
  answer,
}: {
  wid: string;
  pid: string;
  file: FileRow;
  preview: (FileRow & { status: string | null }) | undefined;
  answer: FormAnswer;
}) {
  const hidden = (fileId: string) => (
    <>
      <input type="hidden" name="workspace_id" value={wid} />
      <input type="hidden" name="project_id" value={pid} />
      <input type="hidden" name="file_id" value={fileId} />
    </>
  );
  // Keyed, so one form's message doesn't carry over to the other.
  return preview ? (
    <>
      {preview.status === null ? null : <p>Preview picture: {preview.status}</p>}
      <AuthForm key="remove" action={removePreview} initialState={answer} submitLabel="Remove preview picture">
        {hidden(preview.id)}
        <input type="hidden" name="of_id" value={file.id} />
      </AuthForm>
    </>
  ) : (
    <AuthForm key="add" action={addPreview} initialState={answer} submitLabel="Add preview picture">
      {hidden(file.id)}
      <FileField label="Preview picture" accept={IMAGE_TYPES.join(",")} withSmallCopy />
    </AuthForm>
  );
}

// The viewer's own decision, and every client's current decision with the comment, as a list.
function Decisions({ rows, uid, names }: { rows: Decision[]; uid: string; names: Map<string, string> }) {
  const mine = rows.find((d) => d.client_id !== null && d.client_id === uid);
  return (
    <>
      {mine ? <p>Your decision: {DECISION_LABEL[mine.decision]}</p> : null}
      {rows.length > 0 ? (
        <ul aria-label="Decisions">
          {rows.map((d, i) => (
            // Decisions of former members have no client id, so the key can't be it alone.
            <li key={d.client_id ?? `former-${i}`}>
              {d.client_id === null ? "a former member" : names.get(d.client_id) || "A client"}: {DECISION_LABEL[d.decision]}
              {d.comment ? <> “{d.comment}”</> : null}
            </li>
          ))}
        </ul>
      ) : null}
    </>
  );
}

// The current decisions on these files by file (RLS: members of the workspace), and the names of who
// made them and who uploaded the files:
// an owner gets emails (list_workspace_members is owner-only), a client the display names of
// co-members. A name that can't be read shows as "A client"; the decisions themselves must load.
async function loadDecisions(
  supabase: Awaited<ReturnType<typeof createClient>>,
  workspaceId: string,
  owner: boolean,
  files: FileRow[],
): Promise<{ byFile: Map<string, Decision[]>; names: Map<string, string> }> {
  const byFile = new Map<string, Decision[]>();
  const names = new Map<string, string>();
  if (files.length === 0) return { byFile, names };
  const { data, error } = await supabase
    .from("approvals")
    .select("file_id, client_id, decision, comment")
    .in("file_id", files.map((f) => f.id))
    .order("updated_at")
    .order("client_id");
  if (error) throw new Error(`project page failed: code=${error.code}`);
  const rows = data as Decision[];
  for (const d of rows) byFile.set(d.file_id, [...(byFile.get(d.file_id) ?? []), d]);
  if (owner) {
    const members = await supabase.rpc("list_workspace_members", { p_workspace_id: workspaceId });
    if (members.error) console.warn(`member list failed: code=${members.error.code}`);
    for (const m of (members.data ?? []) as { user_id: string; display_name: string; email: string }[]) {
      names.set(m.user_id, m.email);
    }
  } else {
    const people = [...rows.map((d) => d.client_id), ...files.map((f) => f.uploaded_by)];
    const ids = [...new Set(people.filter((id) => id !== null))];
    const profiles = await supabase.from("profiles").select("id, display_name").in("id", ids);
    if (profiles.error) console.warn(`member profiles failed: code=${profiles.error.code}`);
    for (const p of (profiles.data ?? []) as { id: string; display_name: string | null }[]) {
      names.set(p.id, p.display_name ?? "");
    }
  }
  return { byFile, names };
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
    .select("id, name, kind, content_type, preview_of, size_bytes, state, created_at, uploaded_by")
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
