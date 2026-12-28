import { cache } from "react";
import { createClient } from "@/lib/supabase/server";

// The workspace and project rows that a page and its title (generateMetadata) both need: React's
// cache runs each query once per request. As the signed-in member through RLS (ADR 0004), so a row
// of a workspace the visitor isn't in is null, the same as one that doesn't exist.

export const workspaceRow = cache(async (workspaceId: string) => {
  const supabase = await createClient();
  return supabase.from("workspaces").select("id, name").eq("id", workspaceId).maybeSingle();
});

export const projectRow = cache(async (workspaceId: string, projectId: string) => {
  const supabase = await createClient();
  return supabase.from("projects").select("id, name, status").eq("id", projectId).eq("workspace_id", workspaceId).maybeSingle();
});

/** The page title for names that loaded, innermost first; the not-found title when one is missing. */
export function pageTitle(...names: (string | undefined)[]): string {
  return names.every((n) => n !== undefined) ? `${names.join(" · ")} · Porchlet` : "Page not found · Porchlet";
}
