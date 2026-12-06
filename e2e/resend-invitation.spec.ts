import { EMAILED, inviteEmailLink, inviteFromPage, memberItems, openInvitations } from "@e2e/support/invites";
import { mailCount } from "@e2e/support/mail";
import { expect, test } from "@e2e/support/test";
import { alertIn, chooseFirstPassword, newUser } from "@e2e/support/users";
import { createWorkspace, logInAsAdmin, uniqueName } from "@e2e/support/workspaces";

// M4 issue #114, ADR 0051, spec #104 US8 and D8 (locked, ADR 0049): an owner (the E2E admin, whose
// browser session is AAL2, e2e/support/workspaces.ts) sends a pending invitation again from the
// "Open invitations" list. UI contract: each open invitation's list item has a "Send again" button;
// pressing it answers with the status "Invitation sent again." (anywhere on the page) and emails the
// invited address a new link. The old link stops working; the new one joins.
// Each test drives two browsers through email links, so it gets more than 30 s.
test.describe.configure({ timeout: 90_000 });

test("an owner sends an invitation again: a new email, the old link is refused, the new link joins", async ({
  browser,
  page,
}) => {
  await logInAsAdmin(page);
  const name = uniqueName("Resend");
  await createWorkspace(page, name);
  const client = newUser("resend");
  await inviteFromPage(page, client.email, EMAILED);
  const oldEmailLink = await inviteEmailLink(client.email);
  const oldInvite = new URL(oldEmailLink).searchParams.get("invite")!;
  expect(await mailCount(client.email)).toBe(1);

  const pending = openInvitations(page).filter({ hasText: client.email });
  await expect(pending).toHaveCount(1);
  await pending.getByRole("button", { name: "Send again" }).click();
  const sent = page.getByRole("status").filter({ hasText: "Invitation sent again." });
  await expect(sent).toHaveText("Invitation sent again.");

  // A second email arrives, with a different invite link inside; the list still has one invitation.
  await expect.poll(() => mailCount(client.email), { message: "emails to the invited address" }).toBe(2);
  const newEmailLink = await inviteEmailLink(client.email, 1);
  const newInvite = new URL(newEmailLink).searchParams.get("invite")!;
  expect(newInvite).not.toBe(oldInvite);
  await page.reload();
  await expect(openInvitations(page).filter({ hasText: client.email })).toHaveCount(1);

  // The old email's button joins nobody: the invitation it carries no longer matches.
  const oldCtx = await browser.newContext();
  const oldPage = await oldCtx.newPage();
  await oldPage.goto(oldEmailLink);
  await oldPage.getByRole("button", { name: "Accept invitation" }).click();
  await expect(alertIn(oldPage)).toBeVisible();
  await expect(oldPage).not.toHaveURL(/notice=invite-joined/);
  await oldCtx.close();
  await page.reload();
  await expect(memberItems(page)).toHaveCount(1);
  await expect(openInvitations(page).filter({ hasText: client.email })).toHaveCount(1);

  // The new email's link joins.
  const ctx = await browser.newContext();
  const invitee = await ctx.newPage();
  await invitee.goto(newEmailLink);
  await expect(invitee.getByRole("heading", { level: 1 })).toHaveText("Join your Porchlet workspace");
  await invitee.getByRole("button", { name: "Accept invitation" }).click();
  await expect(invitee).toHaveURL(/\/reset\?notice=invite-joined$/);
  await page.reload();
  await expect(memberItems(page)).toHaveCount(2);
  await expect(memberItems(page).filter({ hasText: client.email })).toContainText("client");
  await expect(openInvitations(page).filter({ hasText: client.email })).toHaveCount(0);

  // The old invite link answers "not valid", not "already used": the token was replaced, not kept.
  // (A new account has to choose its password before it can open other pages.)
  await chooseFirstPassword(invitee, client.password);
  await invitee.goto(oldInvite);
  await invitee.getByRole("button", { name: "Join workspace" }).click();
  await expect(alertIn(invitee)).toHaveText("This invite link is not valid, or the invitation was withdrawn. Ask for a new one.");
  await ctx.close();
});
