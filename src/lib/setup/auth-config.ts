import { AUTH_TEMPLATES } from "./generated";

// What the wizard sets in Supabase Auth (spec #147 D4, ADR 0056 decision 4): the values of
// supabase/config.toml that Porchlet's tests rely on, plus the operator's own SMTP server. Field
// names are the Management API's (supabase.com/docs/reference/api/v1-update-auth-service-config).
// Pure: no I/O, no `next/*` import.

export const SMTP_FIELDS = ["smtp_host", "smtp_port", "smtp_user", "smtp_pass", "smtp_admin_email", "smtp_sender_name"] as const;
export type SmtpSettings = Record<(typeof SMTP_FIELDS)[number], string>;

// The upper bounds only stop a pasted blob from going to Supabase; the Management API validates the rest.
const MAX_FIELD = 512;

/** The six SMTP fields trimmed (the password as typed), or null when one is missing or the port isn't 1 to 65535. */
export function parseSmtp(read: (name: string) => string): SmtpSettings | null {
  const out = {} as SmtpSettings;
  for (const name of SMTP_FIELDS) {
    const value = name === "smtp_pass" ? read(name) : read(name).trim();
    if (value === "" || value.length > MAX_FIELD) return null;
    out[name] = value;
  }
  if (!/^[0-9]{1,5}$/.test(out.smtp_port) || Number(out.smtp_port) < 1 || Number(out.smtp_port) > 65535) return null;
  return out;
}

/** Auth emails an hour that Configure sets; Check accepts this or more. */
export const EMAILS_PER_HOUR = 30;

/** The Auth settings that don't depend on the operator's SMTP server. */
export function fixedAuthSettings(siteUrl: string): Record<string, string | number | boolean> {
  return {
    site_url: siteUrl,
    uri_allow_list: `${siteUrl}/**`,
    password_min_length: 12,
    security_update_password_require_current_password: true,
    rate_limit_token_refresh: 150,
    // Custom SMTP set through the Management API keeps Supabase's built-in hourly email limit until
    // this is set; the dashboard sets 30 (supabase.com/docs/guides/auth/auth-smtp; #244, measured on
    // porchlet-r6). A minimum: Check accepts a higher value an operator chose.
    rate_limit_email_sent: EMAILS_PER_HOUR,
    mailer_autoconfirm: false,
    external_email_enabled: true,
    mfa_totp_enroll_enabled: true,
    mfa_totp_verify_enabled: true,
    // The local stack's values, so that a hosted project doesn't run on Supabase's defaults (#263):
    // both addresses confirm an email change, emailed links live 10 minutes, no anonymous users, no
    // manual identity linking, and the token lifetimes that ADR 0020's session limits build on.
    mailer_secure_email_change_enabled: true,
    mailer_otp_exp: 600,
    external_anonymous_users_enabled: false,
    security_manual_linking_enabled: false,
    jwt_exp: 3600,
    refresh_token_rotation_enabled: true,
    security_refresh_token_reuse_interval: 10,
    mailer_subjects_confirmation: AUTH_TEMPLATES.confirmation.subject,
    mailer_templates_confirmation_content: AUTH_TEMPLATES.confirmation.content,
    mailer_subjects_recovery: AUTH_TEMPLATES.recovery.subject,
    mailer_templates_recovery_content: AUTH_TEMPLATES.recovery.content,
    mailer_subjects_invite: AUTH_TEMPLATES.invite.subject,
    mailer_templates_invite_content: AUTH_TEMPLATES.invite.content,
  };
}

/** The one PATCH body Configure sends. */
export function authPatchBody(siteUrl: string, smtp: SmtpSettings): Record<string, string | number | boolean> {
  return { ...fixedAuthSettings(siteUrl), ...smtp };
}

/**
 * True when a config read from the Management API shows D4's values. The SMTP password is never
 * returned, and the other SMTP fields are the operator's own, so only a custom host is required:
 * without one, Supabase's shared mailer is in use.
 */
export function authConfigMatches(config: unknown, siteUrl: string): boolean {
  if (typeof config !== "object" || config === null || Array.isArray(config)) return false;
  const have = config as Record<string, unknown>;
  // Compared as trimmed text, so a number read back as a string, or a template with another trailing
  // newline, still counts. Whether the real API returns each value as sent is V5 (unverified).
  const text = (v: unknown) => (typeof v === "string" || typeof v === "number" || typeof v === "boolean" ? String(v).trim() : null);
  const same = Object.entries(fixedAuthSettings(siteUrl))
    .filter(([k]) => k !== "rate_limit_email_sent")
    .every(([k, v]) => text(have[k]) === text(v));
  const emails = Number(text(have.rate_limit_email_sent) ?? NaN);
  return same && emails >= EMAILS_PER_HOUR && typeof have.smtp_host === "string" && have.smtp_host !== "";
}
