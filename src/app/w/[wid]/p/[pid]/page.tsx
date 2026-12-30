import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { fileStatus } from "@/lib/files";
import { createClient } from "@/lib/supabase/server";
import { redirectIfUnavailable } from "@/lib/supabase/unavailable";
import { pageTitle, projectRow, workspaceRow } from "@/lib/workspace-rows";
import { isUuid, projectPage } from "@/lib/workspaces";
import { OwnerView } from "./owner-view";
import type { Decision, FileRow } from "./parts";
import { Review } from "./review";

export async function generateMetadata({ params }: PageProps<"/w/[wid]/p/[pid]">): Promise<Metadata> {
  const { wid, pid } = await params;
  if (!isUuid(wid) || !isUuid(pid)) return { title: pageTitle(undefined) };
  const [workspace, project] = await Promise.all([workspaceRow(wid), projectRow(wid, pid)]);
  return { title: pageTitle(project.data?.name, workspace.data?.name) };
}

// One project: its files, and the upload form while it is active (issue #60, ADR 0036). Everything
// comes through RLS as the signed-in member (ADR 0004): a project of a workspace they aren't in
// looks the same as one that doesn't exist, a 404 (threat model T1). Owners' files are
// deliverables, clients' are uploads; every member of the workspace sees and downloads both. The
// owner, and the uploader for their own files, get a Delete button (issue #62), archived projects
// too; start_delete decides again, so the button is only a hint. An owner gets owner-view.tsx, a
// client the review page (review.tsx, spec #299). Every member sees each client's current decision, by email for an owner
// (the only one who gets emails, decision D3) and by display name for a client.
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
  const { byFile, names, clients } = await loadDecisions(supabase, wid, owner, list);
  // A null uploader is already shown as a former member. Names follow the decisions' rule: emails for
  // an owner, display names for a client, and the role when there is no name.
  const uploader = (f: FileRow) =>
    f.uploaded_by === uid
      ? "you"
      : (f.uploaded_by !== null && names.get(f.uploaded_by)) || (f.kind === "deliverable" ? "an owner" : "a client");
  const canDelete = new Set(deletable.map((f) => f.id));
  const shared = {
    wid,
    pid,
    workspaceName: workspace.data.name,
    projectName: project.data.name,
    active,
    files: list,
    previews,
    byFile,
    names,
    uploader,
    canDelete,
    query,
  };
  return owner ? <OwnerView {...shared} clients={clients} /> : <Review {...shared} uid={uid} />;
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
): Promise<{ byFile: Map<string, Decision[]>; names: Map<string, string>; clients: string[] | null }> {
  const byFile = new Map<string, Decision[]>();
  const names = new Map<string, string>();
  // The clients of the workspace, oldest member first: who an owner can be waiting for. Null when
  // they couldn't be read, so that the page says so instead of showing nobody as waited for.
  let clients: string[] | null = [];
  if (files.length === 0) return { byFile, names, clients };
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
    if (members.error) {
      console.warn(`member list failed: code=${members.error.code}`);
      clients = null;
    }
    for (const m of (members.data ?? []) as { user_id: string; role: string; email: string }[]) {
      names.set(m.user_id, m.email);
      if (m.role === "client") clients?.push(m.user_id);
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
  return { byFile, names, clients };
}

// The project's files, each with how it shows when it can't be downloaded (fileStatus, which reads
// the clock, so it runs here rather than in the render).
async function loadFiles(
  supabase: Awaited<ReturnType<typeof createClient>>,
  workspaceId: string,
  projectId: string,
): Promise<FileRow[]> {
  const { data, error } = await supabase
    .from("files")
    .select("id, name, kind, content_type, preview_of, size_bytes, state, created_at, uploaded_by")
    .eq("project_id", projectId)
    .eq("workspace_id", workspaceId)
    .order("created_at")
    .order("id");
  if (error) throw new Error(`project page failed: code=${error.code}`);
  const now = Date.now();
  return (data as Omit<FileRow, "status">[]).map((f) => ({ ...f, status: fileStatus(f.state, f.created_at, now) }));
}

