import { fileItem } from "./files";
import { expect } from "./test";
import type { Page } from "@playwright/test";

/**
 * A client answers a listed file. On a file already answered the form sits behind "Change your
 * answer", and the comment field opens on "Request changes" (spec #299 D10).
 */
export async function answerFile(page: Page, name: string, decision: "Approve" | "Request changes", comment?: string) {
  const item = fileItem(page, name);
  await expect(item).toBeVisible();
  const change = item.locator("summary", { hasText: "Change your answer" });
  if ((await change.count()) > 0 && !(await change.evaluate((s) => (s.parentElement as HTMLDetailsElement).open))) {
    await change.click();
  }
  if (comment !== undefined) {
    const field = item.getByLabel("Comment (optional)");
    if (!(await field.isVisible())) await item.getByRole("button", { name: "Request changes" }).click();
    await field.fill(comment);
  }
  await item.getByRole("button", { name: decision }).click();
}
