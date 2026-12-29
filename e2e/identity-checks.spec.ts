import { recordIdentityCheck, secretClient, sessionClient } from "@e2e/support/clients";
import { confirmedUser, enrolledUser, logInToChallenge, submitCode } from "@e2e/support/mfa";
import { expect, test } from "@e2e/support/test";
import { fillLogin } from "@e2e/support/users";

// ADR 0072: Supabase Auth and the REST API take a session's access token without the password prompt
// of /settings, so the database refuses a change to the account's protection that Porchlet's server
// didn't just check. These tests call them as someone holding the token would.
test.skip(({ browserName }) => browserName !== "chromium", "server-side behaviour: one browser is enough");

test("a session's token alone can't add an authenticator, end sessions or delete the account", async ({ browser, page }) => {
  const user = await confirmedUser(browser, "identity-checks");
  await page.goto("/login");
  await fillLogin(page, user.email, user.password);
  await expect(page).toHaveURL(/\/w$/);
  const holder = await sessionClient(page.context());
  const id = (await holder.auth.getUser()).data.user!.id;

  expect((await holder.auth.mfa.enroll({ factorType: "totp", friendlyName: "Not mine" })).error).not.toBeNull();
  expect((await holder.rpc("end_other_sessions")).error?.message).toBe("identity_check_required");
  expect((await holder.rpc("delete_account")).error?.message).toBe("identity_check_required");
  expect((await holder.rpc("record_identity_check", { p_key: "a guess" })).data).toBe(false);
  const after = await secretClient().auth.admin.getUserById(id);
  expect(after.data.user, "the account is still there").not.toBeNull();
  expect(after.data.user!.factors ?? [], "with no authenticator").toHaveLength(0);

  // One check lets one through.
  await recordIdentityCheck((await holder.auth.getSession()).data.session!.access_token);
  expect((await holder.auth.mfa.enroll({ factorType: "totp", friendlyName: "First" })).error).toBeNull();
  expect((await holder.auth.mfa.enroll({ factorType: "totp", friendlyName: "Second" })).error).not.toBeNull();
});

test("a session's token alone can't remove an authenticator, even past the second factor", async ({ browser, page }) => {
  const user = await enrolledUser(browser, "identity-checks-2fa");
  await logInToChallenge(page, user);
  await submitCode(page, user.factor.next());
  await expect(page).toHaveURL(/\/w$/);
  const holder = await sessionClient(page.context());
  expect((await holder.auth.mfa.unenroll({ factorId: user.factor.factorId })).error).not.toBeNull();
  expect((await holder.auth.mfa.listFactors()).data!.totp).toHaveLength(1);

  // An operator can still delete the account through Supabase's admin API.
  const id = (await holder.auth.getUser()).data.user!.id;
  expect((await secretClient().auth.admin.deleteUser(id)).error).toBeNull();
});
