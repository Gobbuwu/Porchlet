import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { redirectIfUnavailable } from "@/lib/supabase/unavailable";
import { pageTitle, workspaceRow } from "@/lib/workspace-rows";
import { isUuid } from "@/lib/workspaces";

export async function workspaceMetadata(wid: string): Promise<Metadata> {
  return { title: pageTitle(isUuid(wid) ? (await workspaceRow(wid)).data?.name : undefined) };
}

/**
 * The workspace and the viewer's role, for each of its pages. Everything comes through RLS as the
 * signed-in user (ADR 0004): a workspace they don't belong to looks the same as one that doesn't
 * exist, a 404 (threat model T1). `page` is where to come back to after logging in.
 */
export async function loadWorkspace(wid: string, page: (wid: string) => string) {
  if (!isUuid(wid)) notFound();
  const supabase = await createClient();
  const { data: auth, error: claimsError } = await supabase.auth.getClaims();
  redirectIfUnavailable("workspace claims", claimsError);
  if (!auth?.claims?.sub) redirect(`/login?${new URLSearchParams({ next: page(wid) })}`);
  const uid = auth.claims.sub;
  const [workspace, membership] = await Promise.all([
    workspaceRow(wid),
    supabase.from("workspace_members").select("role").eq("workspace_id", wid).eq("user_id", uid).maybeSingle(),
  ]);
  for (const result of [workspace, membership]) redirectIfUnavailable("workspace page", result.error, result.status);
  const loadError = workspace.error ?? membership.error;
  if (loadError) throw new Error(`workspace page failed: code=${loadError.code}`);
  if (!workspace.data || !membership.data) notFound();
  return { supabase, uid, name: workspace.data.name as string, owner: membership.data.role === "owner" };
}
