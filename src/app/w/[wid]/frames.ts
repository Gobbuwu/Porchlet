import type { createClient } from "@/lib/supabase/server";
import { IMAGE_TYPES } from "@/lib/files";
import { redirectIfUnavailable } from "@/lib/supabase/unavailable";
import type { Member } from "./members";

// What each project's frame shows (spec #299 D20): its newest stored deliverable, and where the
// clients' answers on all of them stand.

type File = {
  id: string;
  project_id: string;
  name: string;
  kind: "deliverable" | "preview" | "small";
  content_type: string;
  preview_of: string | null;
  approvals: { client_id: string | null; decision: "approved" | "changes_requested" }[];
};

export type Frame =
  | { shows: "nothing"; state: string }
  | { shows: "picture"; file: string; src: string; state: string }
  | { shows: "cover"; file: string; state: string };

const PAGE = 1000; // PostgREST's row limit (supabase/config.toml max_rows).

async function loadFiles(supabase: Awaited<ReturnType<typeof createClient>>, workspaceId: string): Promise<File[]> {
  const files: File[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error, status } = await supabase
      .from("files")
      .select("id, project_id, name, kind, content_type, preview_of, approvals(client_id, decision)")
      .eq("workspace_id", workspaceId)
      .eq("state", "stored")
      .in("kind", ["deliverable", "preview", "small"])
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .range(from, from + PAGE - 1);
    redirectIfUnavailable("workspace page", error, status);
    if (error) throw new Error(`workspace page failed: code=${error.code}`);
    files.push(...(data as File[]));
    if (data.length < PAGE) return files;
  }
}

export async function loadFrames(
  supabase: Awaited<ReturnType<typeof createClient>>,
  workspaceId: string,
  uid: string,
  owner: boolean,
  members: Member[] | null,
): Promise<(projectId: string) => Frame> {
  const files = await loadFiles(supabase, workspaceId);
  const madeFrom = new Map(files.filter((f) => f.preview_of !== null).map((f) => [`${f.kind}:${f.preview_of}`, f]));
  const clients = members?.filter((m) => m.role === "client") ?? null;

  return (projectId) => {
    const delivered = files.filter((f) => f.project_id === projectId && f.kind === "deliverable");
    const newest = delivered[0];
    if (!newest) return { shows: "nothing", state: "Nothing sent yet" };
    const state = stateOf(delivered, clients, uid, owner);
    // Only the small copy is ever shown here, never the full picture (ADR 0074 decision 8).
    const shown = IMAGE_TYPES.includes(newest.content_type) ? newest : madeFrom.get(`preview:${newest.id}`);
    const small = shown ? madeFrom.get(`small:${shown.id}`) : undefined;
    return small
      ? { shows: "picture", file: newest.name, src: small.id, state }
      : { shows: "cover", file: newest.name, state };
  };
}

function stateOf(delivered: File[], clients: Member[] | null, uid: string, owner: boolean): string {
  // Without the member list nobody can say who is still to answer.
  if (clients === null) return "Answers could not be loaded";
  if (clients.length === 0) return "No client yet";
  const answered = (f: File, client: string) => f.approvals.some((a) => a.client_id === client);
  const waiting = clients.filter((c) => delivered.some((f) => !answered(f, c.userId)));
  if (!owner && waiting.some((c) => c.userId === uid)) return "Waiting for you";
  const changes = delivered.some((f) =>
    f.approvals.some((a) => a.decision === "changes_requested" && clients.some((c) => c.userId === a.client_id)),
  );
  if (changes) return "Changes requested";
  if (waiting.length === 0) return "Approved";
  return waiting.length === 1 ? `Waiting for ${waiting[0].name || "the client"}` : `Waiting for ${waiting.length} clients`;
}
