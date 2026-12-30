import { isUuid } from "@/lib/workspaces";

// The pages with forms, matched exactly (ADR 0029, decision 3). Server Actions and no-JavaScript form
// posts go to the page's own path, and the app has no other POST endpoint, so src/proxy.ts refuses
// a POST anywhere else: on Netlify the hops in front of the app differ by route, and a path no page
// matches, such as /login/x, reaches the app another way. A new page with a form must be added here;
// e2e/host-headers.spec.ts fails until it is.
export const FORM_PAGES: ReadonlySet<string> = new Set([
  "/login",
  "/signup",
  "/forgot",
  "/reset",
  "/mfa",
  "/settings",
  "/auth/confirm",
  "/invite",
  "/w",
  // The setup wizard (M5, ADR 0056): plain form posts, open until setup is locked.
  "/setup",
]);

/**
 * True for a path where a form may post: a page in FORM_PAGES, a workspace page `/w/<uuid>`, its
 * `/people` or `/settings` page, or a project page `/w/<uuid>/p/<uuid>` (M3, the upload form).
 */
export function isFormPage(path: string): boolean {
  if (FORM_PAGES.has(path)) return true;
  const parts = path.split("/");
  if (parts.length === 3) return parts[1] === "w" && isUuid(parts[2]);
  if (parts.length === 4) return parts[0] === "" && parts[1] === "w" && isUuid(parts[2]) && ["people", "settings"].includes(parts[3]);
  return parts.length === 5 && parts[0] === "" && parts[1] === "w" && isUuid(parts[2]) && parts[3] === "p" && isUuid(parts[4]);
}
