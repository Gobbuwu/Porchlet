import { expect } from "@playwright/test";
import type { Locator } from "@playwright/test";

// Actions that can't be undone ask first (#266): the button sits in a closed <details> that names
// the item. getByRole skips a closed step's button, so these find it by includeHidden.

/** The button in `scope`, also while its confirm step is closed: "not offered" must mean not there. */
export const anyButton = (scope: Locator, name: string) =>
  scope.getByRole("button", { name, exact: true, includeHidden: true });

/** The confirm step holding that button. */
export const confirmStep = (scope: Locator, name: string) =>
  scope.locator("details").filter({ has: scope.page().getByRole("button", { name, exact: true, includeHidden: true }) });

/** Press the button, opening its confirm step first when it has one. */
export async function pressAndConfirm(scope: Locator, name: string) {
  await expect(anyButton(scope, name)).toHaveCount(1);
  const step = confirmStep(scope, name);
  if ((await step.count()) > 0) await step.locator("summary").click();
  await anyButton(scope, name).click();
}
