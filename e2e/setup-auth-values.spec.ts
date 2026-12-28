import { readFileSync } from "node:fs";
import { expect, test } from "@e2e/support/test";
import { authConfigMatches, fixedAuthSettings } from "@/lib/setup/auth-config";

// Issue #263 (spec #260 D3): the wizard sets, and Check requires, the hosted equivalents of the
// supabase/config.toml values below. Without them a new instance runs on Supabase's defaults.
// Field names: the Management API's "Updates a project's auth config"
// (supabase.com/docs/reference/api/v1-update-auth-service-config, read 2026-12-28).
const SITE = "https://porchlet.example";
const configured = (): Record<string, unknown> => ({ ...fixedAuthSettings(SITE), smtp_host: "smtp.example" });

const VALUES = [
  // field, value, its name in config.toml, a value Check must refuse
  ["mailer_secure_email_change_enabled", true, "double_confirm_changes", false],
  ["mailer_otp_exp", 600, "otp_expiry", 3600],
  ["external_anonymous_users_enabled", false, "enable_anonymous_sign_ins", true],
  ["security_manual_linking_enabled", false, "enable_manual_linking", true],
  ["jwt_exp", 3600, "jwt_expiry", 604800],
  ["refresh_token_rotation_enabled", true, "enable_refresh_token_rotation", false],
  ["security_refresh_token_reuse_interval", 10, "refresh_token_reuse_interval", 86400],
] as const;

/** The [auth] and [auth.email] keys of supabase/config.toml (the names above are in one of the two). */
function localConfig(name: string): string | undefined {
  const text = readFileSync("supabase/config.toml", "utf8");
  for (const section of ["auth", "auth.email"]) {
    const body = text.split(`\n[${section}]\n`)[1]?.split(/\n\[/)[0] ?? "";
    const line = body.split("\n").find((l) => l.startsWith(`${name} = `));
    if (line) return line.slice(`${name} = `.length);
  }
}

for (const [field, value, local, wrong] of VALUES) {
  test(`Configure sets ${field}, and Check refuses another value or none`, () => {
    expect(fixedAuthSettings(SITE)[field]).toBe(value);
    expect(localConfig(local), `${local} in supabase/config.toml`).toBe(String(value));
    expect(authConfigMatches(configured(), SITE)).toBe(true);
    expect(authConfigMatches({ ...configured(), [field]: wrong }, SITE)).toBe(false);
    const without = configured();
    delete without[field];
    expect(authConfigMatches(without, SITE)).toBe(false);
  });
}
