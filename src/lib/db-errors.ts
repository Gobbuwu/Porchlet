import type { MessageCode } from "@/lib/auth/messages";

// The one mapping from what the database functions raise to the message a form shows (ADR 0042).
// Every key a migration raises is here, and nothing else: e2e/db-error-keys.spec.ts reads the
// migrations and checks both ways. Auth errors have their own mapping (src/lib/auth/messages.ts).

// Raised as `raise exception '<key>' using errcode = ...` (P0001, or 42501 for not_allowed).
export const DB_ERROR_KEYS: Readonly<Record<string, MessageCode>> = {
  not_allowed: "not-allowed",
  // The AAL rules (ADR 0050): an owner action below AAL2, or any call by a user with a verified factor at AAL1.
  mfa_required: "mfa-required",
  // No password check of the last minute (ADR 0072).
  identity_check_required: "current-password-required",
  // delete_account's refusals (ADR 0052): an owner, and the instance admin, can't delete their account.
  owns_workspace: "owns-workspace",
  is_instance_admin: "is-instance-admin",
  // delete_workspace's (ADR 0066). The second is also what the app answers when a file won't go.
  workspace_name_mismatch: "workspace-name-mismatch",
  workspace_has_files: "workspace-has-files",
  invalid_email: "invalid-email",
  already_member: "already-member",
  invitation_pending: "invite-pending",
  workspace_invitation_limit: "invite-workspace-limit",
  hourly_invitation_limit: "invite-hourly-limit",
  invitation_invalid: "invite-invalid",
  invitation_used: "invite-used",
  invitation_expired: "invite-expired",
  invitation_wrong_account: "invite-wrong-account",
  email_not_confirmed: "email-not-confirmed",
  project_archived: "project-is-archived",
  // finish_upload's refusals (ADR 0036 decision 2): the row stays storing and shows "upload failed".
  upload_incomplete: "upload-failed",
  upload_not_storing: "upload-failed",
  // add_file's limits (issue #61).
  type_not_allowed: "file-type-not-allowed",
  file_too_large: "file-too-large",
  quota_exceeded: "file-quota-full",
  upload_rate_limited: "upload-rate-limited",
  // add_file's refusal of a picture (#302, ADR 0074).
  preview_not_allowed: "preview-not-allowed",
  // start_delete's, when a picture was added while the file was being deleted: deleting again works.
  file_has_pictures: "file-delete-failed",
  // start_delete's and finish_delete's (issue #62). The last two leave the row deleting, shown as
  // "file missing"; deleting again resumes.
  upload_in_progress: "upload-in-progress",
  delete_incomplete: "file-delete-failed",
  // set_approval's (issue #63). Archived projects answer project_archived, above.
  invalid_decision: "decision-invalid",
  not_a_deliverable: "not-a-deliverable",
  file_not_stored: "file-not-ready",
};

// Check constraints whose refusal is the form's input, by constraint name (issue #79, ADR 0046):
// the text rule (ADR 0039) refuses more than a form's own checks see, such as a hidden character.
// Any other check violation is a bug, logged by code. e2e/db-error-keys.spec.ts checks that each
// name is added by a migration.
export const CHECK_ERRORS: Readonly<Record<string, MessageCode>> = {
  profiles_display_name_text: "display-name-invalid",
  workspaces_name_text: "workspace-name-invalid",
  projects_name_text: "project-name-invalid",
  invitations_email_text: "invalid-email",
  files_name_text: "file-name-invalid",
  files_content_type_text: "file-type-invalid",
  files_content_type_ascii: "file-type-invalid",
  approvals_comment_text: "approval-comment-invalid",
};

// Postgres's check-violation message ends with the constraint's name in double quotes. Under a
// translated lc_messages it doesn't match, and the error stays unmapped (logged, general answer).
const CHECK_NAME = /violates check constraint "([^"]+)"$/;

/**
 * The message for a database error, or undefined when it is none of the known answers (the caller
 * logs it by code and answers generally). 42501 is always a refusal: RLS on a write, a missing
 * grant, or a function's not_allowed, which all get the same answer. A 23514 counts only for a
 * constraint in CHECK_ERRORS, and a P0001 only when its message is a key.
 */
export function dbErrorCode(error: { code?: string; message?: string }): MessageCode | undefined {
  if (error.code === "42501") return "not-allowed";
  if (error.code === "23514") {
    const name = error.message ? CHECK_NAME.exec(error.message)?.[1] : undefined;
    return name !== undefined && Object.hasOwn(CHECK_ERRORS, name) ? CHECK_ERRORS[name] : undefined;
  }
  if (error.code !== "P0001" || !error.message) return undefined;
  return Object.hasOwn(DB_ERROR_KEYS, error.message) ? DB_ERROR_KEYS[error.message] : undefined;
}
