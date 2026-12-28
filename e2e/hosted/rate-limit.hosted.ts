import { randomBytes, randomInt } from "node:crypto";
import { expect, test } from "@playwright/test";
import { alertIn, fillLogin } from "../support/users";
import { isLoopback } from "./support";

// Runs last in each browser: it spends 5 of the 20 failed logins one address has in 10 minutes
// (src/lib/auth/rate-limit.ts).

test("[M1-US2, M1-US8, M1-US11] the sixth wrong login for an account is refused, whatever X-Forwarded-For says", async ({
  page,
}) => {
  // No such account: the answer is the same as for a wrong password, and nobody gets locked.
  const email = `hc-nobody-${randomBytes(6).toString("hex")}@example.invalid`;
  for (let attempt = 1; attempt <= 6; attempt++) {
    // A made-up address each time: the host's own entry must be the one counted (ADR 0029). A local
    // `next start` has no host in front, so there the header would be believed.
    if (!isLoopback()) await page.setExtraHTTPHeaders({ "x-forwarded-for": `10.${randomInt(256)}.${randomInt(256)}.${attempt}` });
    await page.goto("/login");
    await fillLogin(page, email, `pw-${randomBytes(12).toString("base64url")}`);
    await expect(alertIn(page), `attempt ${attempt}`).toHaveText(
      attempt <= 5 ? "Wrong email or password." : "Too many attempts, try again later.",
    );
  }
});
