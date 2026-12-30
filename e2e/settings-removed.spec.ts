import { aalOf, enrolFactor, enrolledUser, logInToChallenge, submitCode, type Authenticator } from "@e2e/support/mfa";
import { factorItem, factorList, SETTINGS_FACTOR_REMOVED } from "@e2e/support/settings";
import { expect, randomIp, test } from "@e2e/support/test";

// Ticket #307 (spec #299: US9, US10, D16, D17). Locked test (ADR 0049): it fails on main, and the
// implementation PR moves it to e2e/ unchanged.
//
// The cause of "Authenticator removed." not showing (#207): removing a factor checks a code of that
// factor first, which moves the session onto it, so removing it always drops the session to AAL1.
// With another factor left, the session then owes that one's code (ADR 0050), and the page asking
// for it dropped the message.
//
// The contract: after "Remove" with another authenticator left, the browser is at /mfa and the page
// says (role=status) "Authenticator removed."; after that code, /settings says it too.
//
// An authenticator has three codes: enrolment takes Phone's first, adding Backup takes its second,
// and logging in with Backup takes Backup's second.

// "used" is the authenticator the session logged in with; "other" is the one it did not.
for (const [which, removed] of [["used", "Backup"], ["other", "Phone"]] as const) {
  for (const javaScriptEnabled of [true, false]) {
    const how = javaScriptEnabled ? "with" : "without";
    test(`removing the ${which} authenticator shows the message, ${how} JavaScript`, async ({ browser }) => {
      const user = await enrolledUser(browser, `removed-${which}-${how}`, "Phone");
      const factors: Record<string, Authenticator> = { Phone: user.factor, Backup: await enrolFactor(user, "Backup", user.factor) };
      const context = await browser.newContext({ javaScriptEnabled, extraHTTPHeaders: { "x-forwarded-for": randomIp() } });
      try {
        const page = await context.newPage();
        await logInToChallenge(page, user);
        await page.getByLabel("Backup", { exact: true }).check();
        await submitCode(page, factors.Backup.next());
        await expect(page).toHaveURL(/\/w$/);

        await page.goto("/settings");
        const item = factorItem(page, removed);
        await item.getByLabel("Code from this authenticator").fill(factors[removed].next());
        await item.getByRole("button", { name: "Remove" }).click();

        await expect(page).toHaveURL((url) => url.pathname === "/mfa");
        await expect(page.getByRole("status")).toHaveText(SETTINGS_FACTOR_REMOVED);
        expect(await aalOf(context)).toBe("aal1");

        const kept = removed === "Phone" ? "Backup" : "Phone";
        await submitCode(page, factors[kept].next());
        await expect(page).toHaveURL((url) => url.pathname === "/settings");
        await expect(page.getByRole("status")).toHaveText(SETTINGS_FACTOR_REMOVED);
        await expect(factorList(page).getByRole("listitem")).toHaveCount(1);
        await expect(factorItem(page, kept)).toBeVisible();
      } finally {
        await context.close();
      }
    });
  }
}
