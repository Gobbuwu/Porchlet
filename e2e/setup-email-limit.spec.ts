import { expect, test } from "@e2e/support/test";
import { authConfigMatches, fixedAuthSettings } from "@/lib/setup/auth-config";

// M6 #244 (R6, spec #195 D13): custom SMTP set through the Management API keeps Supabase's built-in
// hourly email limit until `rate_limit_email_sent` is set; the dashboard sets 30
// (supabase.com/docs/guides/auth/auth-smtp, read 2026-12-28). Measured on porchlet-r6: the third
// email in an hour after Configure was refused with 429 over_email_send_rate_limit.
const SITE = "https://porchlet.example";
const configured = () => ({ ...fixedAuthSettings(SITE), smtp_host: "smtp.example" });

test("Configure sets the Auth email limit to 30 an hour", () => {
  expect(fixedAuthSettings(SITE).rate_limit_email_sent).toBe(30);
});

test("Check counts an email limit below 30 as missing, and 30 or more as done", () => {
  expect(authConfigMatches(configured(), SITE)).toBe(true);
  expect(authConfigMatches({ ...configured(), rate_limit_email_sent: 100 }, SITE)).toBe(true);
  expect(authConfigMatches({ ...configured(), rate_limit_email_sent: "30" }, SITE)).toBe(true);
  expect(authConfigMatches({ ...configured(), rate_limit_email_sent: 2 }, SITE)).toBe(false);
  const withoutLimit: Record<string, unknown> = configured();
  delete withoutLimit.rate_limit_email_sent;
  expect(authConfigMatches(withoutLimit, SITE)).toBe(false);
});
