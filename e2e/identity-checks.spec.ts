import { recordIdentityCheck, secretClient, sessionClient } from "@e2e/support/clients";
import { confirmedUser, enrolledUser, logInToChallenge, submitCode } from "@e2e/support/mfa";
import { expect, test } from "@e2e/support/test";
import { fillLogin } from "@e2e/support/users";

// ADR 0072: the database makes a change to the account's protection only after a check that Porchlet's
// server recorded. These tests call Supabase directly, because the settings page always records one.
test.skip(({ browserName }) => browserName !== "chromium", "server-side behaviour: one browser is enough");

test("adding an authenticator, ending sessions and deleting the account need a recorded check", async ({ browser, page }) => {
  const user = await confirmedUser(browser, "identity-checks");
  await page.goto("/login");
  await fillLogin(page, user.email, user.password);
  await expect(page).toHaveURL(/\/w$/);
  const client = await sessionClient(page.context());
  const id = (await client.auth.getUser()).data.user!.id;

  expect((await client.auth.mfa.enroll({ factorType: "totp", friendlyName: "Not mine" })).error).not.toBeNull();
  expect((await client.rpc("end_other_sessions")).error?.message).toBe("identity_check_required");
  expect((await client.rpc("delete_account")).error?.message).toBe("identity_check_required");
  expect((await client.rpc("record_identity_check", { p_key: "a guess" })).data).toBe(false);
  const after = await secretClient().auth.admin.getUserById(id);
  expect(after.data.user, "the account is still there").not.toBeNull();
  expect(after.data.user!.factors ?? [], "with no authenticator").toHaveLength(0);

  // One check lets one through.
  await recordIdentityCheck((await client.auth.getSession()).data.session!.access_token);
  expect((await client.auth.mfa.enroll({ factorType: "totp", friendlyName: "First" })).error).toBeNull();
  expect((await client.auth.mfa.enroll({ factorType: "totp", friendlyName: "Second" })).error).not.toBeNull();
});

test("removing an authenticator needs a recorded check", async ({ browser, page }) => {
  const user = await enrolledUser(browser, "identity-checks-2fa");
  await logInToChallenge(page, user);
  await submitCode(page, user.factor.next());
  await expect(page).toHaveURL(/\/w$/);
  const client = await sessionClient(page.context());
  expect((await client.auth.mfa.unenroll({ factorId: user.factor.factorId })).error).not.toBeNull();
  expect((await client.auth.mfa.listFactors()).data!.totp).toHaveLength(1);
});

// A soft delete keeps the user's row, so the database has to tell it from a removal in another way.
for (const soft of [false, true]) {
  test(`an operator ${soft ? "soft-deletes" : "deletes"} an account with an authenticator through the admin API`, async ({ browser, page }) => {
    const user = await enrolledUser(browser, `identity-checks-${soft ? "soft" : "hard"}`);
    await logInToChallenge(page, user);
    const client = await sessionClient(page.context());
    const id = (await client.auth.getUser()).data.user!.id;
    expect((await secretClient().auth.admin.deleteUser(id, soft)).error).toBeNull();
  });
}
