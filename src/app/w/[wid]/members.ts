import type { createClient } from "@/lib/supabase/server";

export type Member = { userId: string; role: "owner" | "client"; name: string; email?: string };

// Owners: every member with their email (list_workspace_members, owner-only). Clients: memberships
// and co-members' profiles through RLS, display names only (decision D3). null when a query failed.
export async function loadMembers(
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
