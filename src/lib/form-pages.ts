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
  "/auth/confirm",
  "/invite",
  "/w",
]);

/** True for a path where a form may post: a page in FORM_PAGES, or a workspace page `/w/<uuid>`. */
export function isFormPage(path: string): boolean {
  return FORM_PAGES.has(path) || (path.startsWith("/w/") && isUuid(path.slice(3)));
}
