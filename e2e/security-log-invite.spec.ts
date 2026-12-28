import { startApp } from "@e2e/support/app-server";
import { EMAILED, inviteEmailLink, inviteFromPage } from "@e2e/support/invites";
import { literal, query } from "@e2e/support/pg-wire";
import { expect, randomIp, test } from "@e2e/support/test";
import { createWorkspace, logInAsAdmin, uniqueName } from "@e2e/support/workspaces";
import { newUser } from "@e2e/support/users";

// Issue #270 (ASVS 5.0.0 16.3.3): joining from an emailed link runs outside the workspace actions'
// module, so its refusal needs a log line of its own.
test.skip(({ browserName }) => browserName !== "chromium", "server-side behaviour: one browser is enough");

test("an emailed invitation that the database refuses is logged as a refused action", async ({ browser, page }) => {
  await logInAsAdmin(page);
  await createWorkspace(page, uniqueName("Refused invite"));
  const { email } = newUser("security-log-invite");
  await inviteFromPage(page, email, EMAILED);
  const link = new URL(await inviteEmailLink(email));
  await query(`update public.invitations set expires_at = now() - interval '1 minute' where email = ${literal(email)}`);

  const app = await startApp();
  try {
    const context = await browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": randomIp() } });
    const invitee = await context.newPage();
    await invitee.goto(`${app.origin}${link.pathname}${link.search}`);
    await invitee.getByRole("button", { name: "Accept invitation" }).click();
    await expect(invitee).toHaveURL(/\/reset\?error=/);
    const refused = () =>
      app
        .output()
        .split("\n")
        .filter((l) => l.startsWith("{"))
        .map((l) => JSON.parse(l) as Record<string, string>)
        .find((l) => l.event === "workspace-action");
    await expect.poll(refused).toMatchObject({ outcome: "failure", action: "invite accept" });
    expect(refused()!.reason).toBeTruthy();
    expect(refused()!.user).toMatch(/^[0-9a-f-]{36}$/);
    expect(app.output()).not.toContain(email);
    await context.close();
  } finally {
    await app.stop();
  }
});
