import type { Locator, Page } from "@playwright/test";
import { expect } from "./test";

// Projects, people and settings become pages of their own in #305 (spec #299 D13). These open the
// right place before and after that: until then there is no menu and no "Edit project", and
// everything is on the one page.

export async function openSection(page: Page, name: "Projects" | "People" | "Settings") {
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  const menu = page.getByRole("navigation", { name: "Workspace" });
  if ((await menu.count()) === 0) return;
  const link = menu.getByRole("link", { name, exact: true });
  await link.click();
  await expect(link).toHaveAttribute("aria-current", "page");
}

/** Shows a project's rename and archive forms. */
export async function openEdit(project: Locator) {
  await expect(project).toBeVisible();
  const summary = project.locator("summary", { hasText: "Edit project" });
  if ((await summary.count()) > 0 && !(await project.getByLabel("New name").isVisible())) await summary.click();
}
