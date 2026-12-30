// Every message the app's forms show (auth, and from M2 the workspace pages), by code. Raw server
// and database messages are never shown.
// The codes also travel in the URL after a form posted without JavaScript (ADR 0018) and in
// redirects; src/lib/form-answer.ts reads back only these, so a page only ever shows one of these
// fixed texts, never text taken from the URL.
// Error codes: https://supabase.com/docs/guides/auth/debugging/error-codes

export const MESSAGES = {
  "too-many-attempts": "Too many attempts, try again later.",
  "something-went-wrong": "Something went wrong. Try again.",
  "wrong-credentials": "Wrong email or password.",
  "email-not-confirmed": "Confirm your email first. The link is in the email we sent you.",
  "weak-password": "Choose a longer password: at least 12 characters.",
  "common-password": "Choose a different password: this one is too common or has appeared in a data breach.",
  "password-has-name": "Choose a password that doesn't contain “Porchlet” or the first part of your email address.",
  "password-too-long":
    "Choose a shorter password: at most 72 bytes, which is 72 plain letters or digits, or fewer with accents, other alphabets or emoji.",
  "password-change-required":
    "The password you logged in with is too short, too common or has appeared in a data breach. Choose a new one to continue.",
  "new-password-required": "Save a new password to continue, or log out.",
  "same-password": "Choose a password that is different from your current one.",
  "current-password-required": "Enter your current password.",
  "current-password-wrong": "Your current password is wrong.",
  // A password session of a user with a verified factor can't change the password (Supabase Auth's
  // insufficient_aal, measured in M4.md section 6). The first words are a link to /mfa (answer-text.tsx).
  "password-needs-code": "Enter a code from your authenticator app to change your password.",
  "invalid-email": "Enter a valid email address.",
  "link-used": "This link has expired or was already used. Ask for a new one.",
  "link-invalid": "This link is not valid. Ask for a new one.",
  "reset-expired": "Your reset link has expired. Ask for a new one.",
  "session-ended": "Your session has ended. Log in again.",
  "signup-disabled": "Sign-up is turned off on this site.",
  // The words "/setup" are a link (src/components/answer-text.tsx). M5 #190.
  "setup-not-complete": "This site isn't set up yet, so it can't take sign-ups. The person who runs it finishes setup at /setup first.",
  "signup-sent": "Check your email for a link to confirm your account.",
  "email-confirmed": "Your email is confirmed. Choose a password to continue.",
  "confirmed-use-forgot": "Your email is confirmed, but your session could not start. Use “Forgot your password?” to choose a password.",
  "reset-sent": "If an account uses that email, we sent it a link to choose a new password.",
  "password-changed": "Your password has been changed.",
  "signed-out": "You are signed out.",
  // Two-factor sign-in (M4, ADR 0050): also what a reused code answers.
  "mfa-code-wrong": "That code is wrong. Try again.",
  // The settings page's two-factor forms (M4, issue #112).
  "mfa-enabled": "Two-factor sign-in is on.",
  "mfa-factor-removed": "Authenticator removed.",
  "mfa-name-invalid": "Enter a name of 1 to 40 characters, without hidden or control characters.",
  "mfa-name-taken": "You already have an authenticator with that name. Choose another name.",
  "mfa-enrol-expired": "Setting up took too long, or was started elsewhere. Set up again.",
  "display-name-saved": "Display name saved.",
  "display-name-invalid": "A display name can be up to 80 characters, without hidden or control characters.",
  // Ending sessions (ADR 0069).
  "sessions-ended": "Ended. Any browser you signed out has to log in again.",
  // Deleting an account (M4, issue #115, ADR 0052). The two refusals are delete_account's.
  "account-deleted": "Your account has been deleted.",
  "owns-workspace": "You own a workspace, so you can't delete your account yet.",
  "is-instance-admin": "This is the instance admin's account, so it can't be deleted.",
  // The setup wizard's last step (M5, ADR 0056): shown on the login page the claim redirects to.
  "setup-complete": "Setup is complete. Log in with the admin account to create workspaces.",
  // Workspaces and projects (M2).
  "not-allowed": "You can't do that in this workspace.",
  // ADR 0050. The words "Settings" in this text are a link to /settings (src/components/answer-text.tsx).
  "mfa-required": "Turn on two-factor sign-in in Settings to do this.",
  "workspace-name-invalid": "Enter a workspace name of 1 to 80 characters, without hidden or control characters.",
  "project-name-invalid": "Enter a project name of 1 to 120 characters, without hidden or control characters.",
  "workspace-created": "Workspace created.",
  "workspace-renamed": "Workspace renamed.",
  // Deleting a workspace (issue #267, ADR 0066).
  "workspace-deleted": "Workspace deleted.",
  "workspace-name-mismatch": "That isn't this workspace's name, so nothing was deleted.",
  "workspace-has-files": "Some files couldn't be deleted, so the workspace is still here. Try again.",
  "workspace-upload-in-progress": "A file is still uploading. Try again 15 minutes after it was added.",
  "project-created": "Project created.",
  "project-renamed": "Project renamed.",
  "project-archived": "Project archived.",
  "project-restored": "Project restored.",
  "member-removed": "Member removed.",
  "left-workspace": "You left the workspace.",
  // Invites (M2 PR 3, ADR 0024).
  "invite-sent": "Invitation emailed. You can also copy the link below and send it yourself.",
  "invite-has-account":
    "This address already has an account, so no email was sent. Copy the link below and send it to them.",
  "invite-email-failed": "The invitation was made, but the email could not be sent. Copy the link below and send it yourself.",
  "invite-revoked": "Invitation withdrawn.",
  // ADR 0051: sent again with a new link; the old one no longer works.
  "invite-resent": "Invitation sent again.",
  "invite-resend-email-failed":
    "The invitation has a new link, but the email could not be sent. Copy the link below and send it yourself. The old link no longer works.",
  "invite-already-accepted": "This invitation was already accepted, so it can't be withdrawn.",
  "invite-pending": "This address already has an open invitation. Withdraw it first to send a new one.",
  "invite-workspace-limit": "This workspace has 20 open invitations. Withdraw some before inviting more.",
  "invite-hourly-limit": "You have sent 20 invitations in the last hour. Try again later.",
  "already-member": "This person is already a member of the workspace.",
  "invite-invalid": "This invite link is not valid, or the invitation was withdrawn. Ask for a new one.",
  "invite-used": "This invitation was already used.",
  "invite-expired": "This invitation has expired. Ask for a new one.",
  "invite-wrong-account":
    "This invitation is for a different email address. Log out, then log in with the address it was sent to.",
  "invite-joined": "You joined the workspace. Choose a password to finish setting up your account.",
  "invite-not-joined":
    "Your account is ready, but the invitation could not be used just now. Choose a password, then open the invite link again.",
  "invite-email-link-used":
    "The sign-in part of this email's link has expired or was already used; the invitation may still be open. Log in with the invited address to join. No password yet? Use \"Forgot your password?\" with that address first, then open the email's link again.",
  "joined-workspace": "You joined the workspace.",
  // Files (M3, ADR 0036).
  "file-uploaded": "File uploaded.",
  "file-required": "Choose a file to upload.",
  "file-name-invalid":
    "This file's name can't be used: rename the file to 1 to 255 characters, without hidden or control characters, and try again.",
  "file-type-invalid": "This file's type can't be read. Try another file.",
  "upload-failed": "The upload failed. Try again.",
  // add_file's limits (issue #61, ADR 0034 and 0036). The cap is 4 MiB (4,194,304 bytes), shown
  // as "4 MB"; the quota is 200,000,000 bytes.
  "file-too-large": "This file is too big. Files can be up to 4 MB.",
  "file-type-not-allowed":
    "This type of file can't be uploaded. Use a PDF, an Office or OpenDocument file, text, CSV, PNG, JPEG, WebP, GIF, MP3, MP4 or ZIP (zip anything else).",
  "file-quota-full": "This workspace's 200 MB of file space is full. Delete files to make room.",
  "upload-rate-limited": "You've uploaded 30 files in the last hour. Try again later.",
  // Deletes (issue #62, ADR 0036 decision 5).
  "file-deleted": "File deleted.",
  // Preview pictures (#302, ADR 0074).
  "preview-added": "Preview picture added.",
  "preview-removed": "Preview picture removed.",
  "preview-not-allowed": "This file can't have a new preview picture. Reload the page to see what it has.",
  "preview-type-not-allowed":
    "This type of file can't be uploaded as a preview picture. Use a PNG, JPEG, WebP or GIF.",
  "file-delete-failed": "The file couldn't be deleted. Try again.",
  "upload-in-progress": "This file is still uploading. It can be deleted 15 minutes after it was added.",
  // Approvals (issue #63, spec #48 D6).
  "decision-saved": "Decision saved.",
  "decision-invalid": "Choose Approve or Request changes.",
  "not-a-deliverable": "Only the owner's deliverables can be approved.",
  "file-not-ready": "This file isn't ready to be approved. Reload the page and try again.",
  "approval-comment-invalid":
    "The comment can be up to 2000 characters, without hidden or control characters.",
  "project-is-archived": "This project is archived, so its files can no longer be added or decided on.",
} as const;

export type MessageCode = keyof typeof MESSAGES;

export const TOO_MANY_ATTEMPTS: MessageCode = "too-many-attempts";
export const GENERIC_ERROR: MessageCode = "something-went-wrong";

type AuthErrorLike = { status?: number; code?: string };

// The one mapping from a Supabase Auth error code to the message a form shows, like DB_ERROR_KEYS
// for database errors (ADR 0042, src/lib/db-errors.ts). The rate limits are not listed: they are
// matched by HTTP 429 and the "over_" prefix in authErrorCode. Any other code gets the general
// answer.
export const AUTH_ERROR_CODES: Readonly<Record<string, MessageCode>> = {
  invalid_credentials: "wrong-credentials",
  email_not_confirmed: "email-not-confirmed",
  weak_password: "weak-password",
  same_password: "same-password",
  // With require_current_password on (ADR 0023).
  current_password_required: "current-password-required",
  current_password_invalid: "current-password-wrong",
  email_address_invalid: "invalid-email",
  validation_failed: "invalid-email",
  otp_expired: "link-used",
  signup_disabled: "signup-disabled",
};

export function authErrorCode(error: AuthErrorLike): MessageCode {
  // Every Supabase Auth rate limit answers HTTP 429 (over_request_rate_limit,
  // over_email_send_rate_limit, over_sms_send_rate_limit).
  if (error.status === 429 || error.code?.startsWith("over_")) return TOO_MANY_ATTEMPTS;
  const code = error.code;
  return code !== undefined && Object.hasOwn(AUTH_ERROR_CODES, code) ? AUTH_ERROR_CODES[code] : GENERIC_ERROR;
}
