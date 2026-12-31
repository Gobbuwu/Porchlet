"use server";

import { refresh } from "next/cache";
import { cookies, headers } from "next/headers";
import type { PostgrestError, SupabaseClient } from "@supabase/supabase-js";
import { GENERIC_ERROR, type MessageCode } from "@/lib/auth/messages";
import { field, type FormAnswer } from "@/lib/form-answer";
import { IMAGE_TYPES, SMALL_COPY } from "@/lib/files";
import { isHttps } from "@/lib/http";
import { inviteLink, NEW_INVITE_MAX_AGE, newInviteCookieName, siteOrigin } from "@/lib/invites";
import { hardenCookie } from "@/lib/supabase/config";
import { removeFiles, sendInviteEmail, storeFile } from "@/lib/supabase/admin";
import { isUuid, nameProblem, peoplePage, projectPage, settingsPage, workspacePage } from "@/lib/workspaces";
import { type Refusal, refuse, runWorkspaceAction, type Supabase } from "@/lib/workspace-action";
import { workspaceForms } from "./[wid]/forms";
import { projectForms } from "./[wid]/p/[pid]/forms";
import { workspacesForms } from "./forms";

// Workspace and project writes (M2 PR 2), as Server Actions (decision D5). Each one is a workspace
// action (src/lib/workspace-action.ts, ADR 0042), which runs the ID guard, the signed-in check, the
// call as the signed-in user, and the answer; each action here states only its page, form key,
// field checks, call and success notice. RLS and the RPCs decide what it may change (ADR 0004,
// ADR 0006). e2e/workspaces.spec.ts replays a cross-site POST, which Next.js refuses.
//
// Success redirects to the page with a notice, on both paths, so the page renders fresh data.
// A refusal answers the form that was posted (answer(), ADR 0018 and ADR 0025).

export async function createWorkspace(_state: FormAnswer, formData: FormData): Promise<FormAnswer> {
  return runWorkspaceAction(formData, {
    name: "workspace create",
    ids: {},
    page: "/w",
    form: workspacesForms.createWorkspace,
    input: (fd) => {
      const name = field(fd, "name").trim();
      return nameProblem(name, 80) ? refuse("workspace-name-invalid") : name;
    },
    call: ({ supabase }, name) => supabase.rpc("create_workspace", { p_name: name }),
    returns: "value",
    done: (id) =>
      typeof id === "string" ? { to: workspacePage(id), notice: "workspace-created" } : refuse(GENERIC_ERROR),
  });
}

export async function renameWorkspace(_state: FormAnswer, formData: FormData): Promise<FormAnswer> {
  return runWorkspaceAction(formData, {
    name: "workspace rename",
    ids: { workspace_id: isUuid },
    page: ({ workspace_id }) => settingsPage(workspace_id),
    form: workspaceForms.renameWorkspace,
    owner: ({ workspace_id }) => workspace_id,
    input: (fd) => {
      const name = field(fd, "name").trim();
      return nameProblem(name, 80) ? refuse("workspace-name-invalid") : name;
    },
    call: ({ supabase, ids }, name) =>
      supabase.from("workspaces").update({ name }).eq("id", ids.workspace_id).select("id"),
    returns: "rows",
    done: () => ({ notice: "workspace-renamed" }),
  });
}

// An owner deletes a workspace by typing its name (issue #267, ADR 0066). delete_workspace decides:
// it answers workspace_has_files only to an owner at AAL2 who gave the right name, so only then are
// the files deleted, and it is asked again. Stopped halfway, a second try goes on with what is left.
export async function deleteWorkspace(_state: FormAnswer, formData: FormData): Promise<FormAnswer> {
  return runWorkspaceAction(formData, {
    name: "workspace delete",
    ids: { workspace_id: isUuid },
    page: ({ workspace_id }) => settingsPage(workspace_id),
    form: workspaceForms.deleteWorkspace,
    input: (fd) => field(fd, "name").trim(),
    call: async ({ supabase, ids }, name): Promise<{ data: { refused: MessageCode | null }; error: PostgrestError | null }> => {
      const remove = () => supabase.rpc("delete_workspace", { p_workspace_id: ids.workspace_id, p_name: name });
      const first = await remove();
      if (first.error?.message !== "workspace_has_files") return { data: { refused: null }, error: first.error };
      const refused = await deleteAllFiles(supabase, ids.workspace_id);
      if (refused) return { data: { refused }, error: null };
      return { data: { refused: null }, error: (await remove()).error };
    },
    returns: "value",
    done: ({ refused }) => (refused ? refuse(refused) : { to: "/w", notice: "workspace-deleted" }),
  });
}

/** Deletes a workspace's files, 20 at a time, as deleteFile does one. The message when one is left. */
async function deleteAllFiles(supabase: Supabase, workspaceId: string): Promise<MessageCode | null> {
  // An upload still running can't be deleted yet: say so before any other file is gone.
  const running = await supabase
    .from("files")
    .select("id")
    .eq("workspace_id", workspaceId)
    .eq("state", "storing")
    .gt("created_at", new Date(Date.now() - 15 * 60 * 1000).toISOString())
    .limit(1);
  if (running.error) {
    console.warn(`workspace delete upload check failed: code=${running.error.code}`);
    return "workspace-has-files";
  }
  if (running.data.length > 0) return "workspace-upload-in-progress";
  // Pictures before what they were made from (ADR 0074): small copies, previews, then the files.
  for (const kinds of [["small"], ["preview"], ["deliverable", "upload"]]) {
    const refused = await deleteFilesOfKinds(supabase, workspaceId, kinds);
    if (refused) return refused;
  }
  return null;
}

async function deleteFilesOfKinds(supabase: Supabase, workspaceId: string, kinds: string[]): Promise<MessageCode | null> {
  for (;;) {
    const { data: files, error } = await supabase
      .from("files")
      .select("id")
      .eq("workspace_id", workspaceId)
      // eslint-disable-next-line no-restricted-syntax -- kinds, a fixed list, not ids
      .in("kind", kinds)
      .limit(20);
    if (error) {
      console.warn(`workspace delete file list failed: code=${error.code}`);
      return "workspace-has-files";
    }
    if (files.length === 0) return null;
    const started = await Promise.all(files.map((f) => supabase.rpc("start_delete", { p_file_id: f.id })));
    const failed = started.find((r) => r.error)?.error;
    if (failed) {
      if (failed.message === "upload_in_progress") return "workspace-upload-in-progress";
      console.warn(`workspace delete file start failed: code=${failed.code}`);
      return "workspace-has-files";
    }
    if (!(await removeFiles(started.map((r) => r.data as string)))) return "workspace-has-files";
    const finished = await Promise.all(files.map((f) => supabase.rpc("finish_delete", { p_file_id: f.id })));
    const unfinished = finished.find((r) => r.error)?.error;
    if (unfinished) {
      console.warn(`workspace delete file finish failed: code=${unfinished.code}`);
      return "workspace-has-files";
    }
  }
}

export async function createProject(_state: FormAnswer, formData: FormData): Promise<FormAnswer> {
  return runWorkspaceAction(formData, {
    name: "workspace project-create",
    ids: { workspace_id: isUuid },
    page: ({ workspace_id }) => workspacePage(workspace_id),
    form: workspaceForms.createProject,
    owner: ({ workspace_id }) => workspace_id,
    input: (fd) => {
      const name = field(fd, "name").trim();
      return nameProblem(name, 120) ? refuse("project-name-invalid") : name;
    },
    call: ({ supabase, ids }, name) => supabase.from("projects").insert({ workspace_id: ids.workspace_id, name }),
    returns: "nothing",
    done: () => ({ notice: "project-created" }),
  });
}

// Updates one project of the workspace; no row back means RLS refused it (not an owner) or the
// project isn't in this workspace, which get the same answer.
function updateProject(
  formData: FormData,
  form: (projectId: string) => string,
  change: (formData: FormData) => { values: { name?: string; status?: string }; notice: MessageCode } | Refusal,
): Promise<FormAnswer> {
  return runWorkspaceAction(formData, {
    name: "workspace project-update",
    ids: { workspace_id: isUuid, project_id: isUuid },
    page: ({ workspace_id }) => workspacePage(workspace_id),
    form: ({ project_id }) => form(project_id),
    owner: ({ workspace_id }) => workspace_id,
    input: change,
    call: ({ supabase, ids }, { values }) =>
      supabase
        .from("projects")
        .update(values)
        .eq("id", ids.project_id)
        .eq("workspace_id", ids.workspace_id)
        .select("id"),
    returns: "rows",
    done: (_rows, _ctx, { notice }) => ({ notice }),
  });
}

export async function renameProject(_state: FormAnswer, formData: FormData): Promise<FormAnswer> {
  return updateProject(formData, workspaceForms.rename, (fd) => {
    const name = field(fd, "name").trim();
    return nameProblem(name, 120) ? refuse("project-name-invalid") : { values: { name }, notice: "project-renamed" };
  });
}

export async function setProjectStatus(_state: FormAnswer, formData: FormData): Promise<FormAnswer> {
  return updateProject(formData, workspaceForms.status, (fd) => {
    const status = field(fd, "status");
    if (status === "archived") return { values: { status }, notice: "project-archived" };
    if (status === "active") return { values: { status }, notice: "project-restored" };
    return refuse(GENERIC_ERROR);
  });
}

// An owner removes another member. The delete policy lets owners remove anyone but themselves
// (so a workspace keeps its owner); clients can remove no one but themselves (leaveWorkspace).
export async function removeMember(_state: FormAnswer, formData: FormData): Promise<FormAnswer> {
  return runWorkspaceAction(formData, {
    name: "workspace member-remove",
    ids: { workspace_id: isUuid, user_id: isUuid },
    page: ({ workspace_id }) => peoplePage(workspace_id),
    form: ({ user_id }) => workspaceForms.member(user_id),
    owner: ({ workspace_id }) => workspace_id,
    call: ({ supabase, ids }) =>
      supabase
        .from("workspace_members")
        .delete()
        .eq("workspace_id", ids.workspace_id)
        .eq("user_id", ids.user_id)
        .select("user_id"),
    returns: "rows",
    done: () => ({ notice: "member-removed" }),
  });
}

// A client leaves. Owners can't (the delete policy), so their attempt gets "not allowed".
export async function leaveWorkspace(_state: FormAnswer, formData: FormData): Promise<FormAnswer> {
  return runWorkspaceAction(formData, {
    name: "workspace leave",
    ids: { workspace_id: isUuid },
    page: ({ workspace_id }) => peoplePage(workspace_id),
    form: workspaceForms.leave,
    call: ({ supabase, uid, ids }) =>
      supabase
        .from("workspace_members")
        .delete()
        .eq("workspace_id", ids.workspace_id)
        .eq("user_id", uid)
        .select("user_id"),
    returns: "rows",
    done: () => ({ to: "/w", notice: "left-workspace" }),
  });
}

// An owner invites an email address (ADR 0024). create_invitation runs as the owner, so the owner
// check and both caps (20 pending per workspace, 20 per owner per hour; the only limit on invite
// emails, M2.md D2) apply before anything is sent. Only then is the secret key used, for the email.
// The page shows the link to copy, from a short-lived HttpOnly cookie: the database keeps only the
// token's hash, and the URL is no place for it (ADR 0024 section 4). The link alone is no use to
// anyone else: accept_invitation also needs a session of the invited address (threat T5).
export async function inviteClient(_state: FormAnswer, formData: FormData): Promise<FormAnswer> {
  return runWorkspaceAction(formData, {
    name: "workspace invite",
    ids: { workspace_id: isUuid },
    page: ({ workspace_id }) => peoplePage(workspace_id),
    form: workspaceForms.invite,
    email: inviteEmail,
    input: (fd) => {
      const origin = siteOrigin();
      if (!origin) {
        console.warn("invite refused: SITE_URL is missing or not a bare http(s) origin");
        return refuse(GENERIC_ERROR);
      }
      return { origin, email: inviteEmail(fd) };
    },
    call: ({ supabase, ids }, { email }) =>
      supabase
        .rpc("create_invitation", { p_workspace_id: ids.workspace_id, p_email: email })
        .single<{ invitation_id: string; token: string }>(),
    returns: "value",
    done: async (invitation, { supabase, ids }, { origin, email }) =>
      emailInvitation(supabase, ids.workspace_id, invitation, email, origin, {
        sent: "invite-sent",
        hasAccount: "invite-has-account",
        failed: "invite-email-failed",
      }),
  });
}

// Emails an invitation's link and leaves it for the owner to copy: the shared end of inviteClient
// and resendInvitation. An unconfirmed sign-up with the address is deleted first, so the invite
// makes a fresh account with no password; a database trigger drops any password an invited account
// has when it is confirmed (ADR 0024 section 7). If the check fails, no email is sent. The page
// shows the link from a short-lived cookie whatever the email's outcome.
async function emailInvitation(
  supabase: SupabaseClient,
  workspaceId: string,
  invitation: { invitation_id: string; token: string },
  email: string | null,
  origin: string,
  notices: { sent: MessageCode; hasAccount: MessageCode; failed: MessageCode },
): Promise<{ notice: MessageCode }> {
  const link = inviteLink(origin, invitation.token);
  const cleared = await clearUnconfirmedSignup(supabase, invitation.invitation_id);
  const sent = cleared === null || email === null ? "failed" : await sendInviteEmail(email, link);
  const notice = sent === "sent" ? notices.sent : sent === "has-account" ? notices.hasAccount : notices.failed;
  const secure = isHttps(await headers());
  (await cookies()).set(newInviteCookieName(secure), `${workspaceId}.${invitation.token}`, {
    ...hardenCookie({}, secure),
    sameSite: "strict",
    maxAge: NEW_INVITE_MAX_AGE,
  });
  return { notice };
}

// An owner sends an open invitation again (ADR 0051). Only a token's hash is stored, so
// resend_invitation, as the owner, makes a new token (the old link stops working), restarts the
// 7 days and counts as one of the owner's 20 sends an hour; it refuses an accepted invitation, a
// client, and an owner below AAL2. The email goes to the invitation's own address, read back as
// the owner (the form carries only ids), the way inviteClient's does.
export async function resendInvitation(_state: FormAnswer, formData: FormData): Promise<FormAnswer> {
  return runWorkspaceAction(formData, {
    name: "workspace invite-resend",
    ids: { workspace_id: isUuid, invitation_id: isUuid },
    page: ({ workspace_id }) => peoplePage(workspace_id),
    form: ({ invitation_id }) => workspaceForms.resend(invitation_id),
    input: () => {
      const origin = siteOrigin();
      if (!origin) {
        console.warn("invite resend refused: SITE_URL is missing or not a bare http(s) origin");
        return refuse(GENERIC_ERROR);
      }
      return origin;
    },
    call: ({ supabase, ids }) => supabase.rpc("resend_invitation", { p_invitation_id: ids.invitation_id }),
    returns: "value",
    done: async (token, { supabase, ids }, origin) => {
      // resend_invitation returns text; anything else is a bug, and refusing here is all that is left.
      if (typeof token !== "string") return refuse(GENERIC_ERROR);
      const { data: row } = await supabase
        .from("invitations")
        .select("email")
        .eq("id", ids.invitation_id)
        .eq("workspace_id", ids.workspace_id)
        .maybeSingle<{ email: string }>();
      // The token is already replaced, so a failed read sends nothing but still leaves the new link on the page.
      return emailInvitation(
        supabase,
        ids.workspace_id,
        { invitation_id: ids.invitation_id, token },
        row?.email ?? null,
        origin,
        { sent: "invite-resent", hasAccount: "invite-has-account", failed: "invite-resend-email-failed" },
      );
    },
  });
}

function inviteEmail(formData: FormData): string {
  return field(formData, "email").trim().toLowerCase();
}

// Deletes the invitation's address's unconfirmed, never-used account that has a password: someone
// signed up with the address, and the invite would keep their password (ADR 0024 section 7).
// Returns how many accounts were deleted, or null when the check failed.
async function clearUnconfirmedSignup(supabase: SupabaseClient, invitationId: string): Promise<number | null> {
  const { data, error } = await supabase.rpc("clear_unconfirmed_signup", { p_invitation_id: invitationId });
  if (error || typeof data !== "number") {
    console.warn(`invite account check failed: code=${error?.code}`);
    return null;
  }
  if (data > 0) console.warn("invite account check: deleted an unconfirmed sign-up with the invited address");
  return data;
}

// An owner withdraws an invitation that is not yet accepted (the owners' delete policy allows only
// those, ADR 0026; the filter here says so too). An accepted one stays as the record of the join.
// A trigger then deletes the invited account if nobody used it and no other
// invitation for that address is open (T8, ADR 0024).
export async function revokeInvitation(_state: FormAnswer, formData: FormData): Promise<FormAnswer> {
  return runWorkspaceAction(formData, {
    name: "workspace invite-revoke",
    ids: { workspace_id: isUuid, invitation_id: isUuid },
    page: ({ workspace_id }) => peoplePage(workspace_id),
    form: ({ invitation_id }) => workspaceForms.invitation(invitation_id),
    owner: ({ workspace_id }) => workspace_id,
    call: ({ supabase, ids }) =>
      supabase
        .from("invitations")
        .delete()
        .eq("id", ids.invitation_id)
        .eq("workspace_id", ids.workspace_id)
        .is("accepted_at", null)
        .select("id"),
    // Accepted since the page loaded (owners can read their workspaces' invitations): say so,
    // rather than the general refusal a foreign or missing invitation gets.
    returns: "rows",
    noRows: async ({ supabase, ids }) => {
      const { data: row } = await supabase
        .from("invitations")
        .select("accepted_at")
        .eq("id", ids.invitation_id)
        .eq("workspace_id", ids.workspace_id)
        .maybeSingle<{ accepted_at: string | null }>();
      return row?.accepted_at ? "invite-already-accepted" : "not-allowed";
    },
    done: () => ({ notice: "invite-revoked" }),
  });
}

// A member adds a file to a project (issue #60, ADR 0036 decision 2): the row first, then the
// bytes, then the row says so. add_file, as the signed-in member, decides everything (membership,
// an active project, the text rule on the name, ADR 0034's type list, the 4 MiB cap, the workspace's
// 200 MB quota and 30 uploads an hour per account; issue #61) and returns the row's object_path. Only then does the secret key store these
// bytes, at that path and nowhere else. finish_upload, again as the member, records that they
// landed. Any failure after add_file leaves the row storing: it shows "upload failed", and a
// delete after the 15-minute store lease clears it (#62). The size is the bytes received, never a
// form field.
export async function uploadFile(_state: FormAnswer, formData: FormData): Promise<FormAnswer> {
  return runWorkspaceAction(formData, {
    name: "file upload",
    ids: { workspace_id: isUuid, project_id: isUuid },
    page: ({ workspace_id, project_id }) => projectPage(workspace_id, project_id),
    form: projectForms.upload,
    input: (fd) => {
      const file = fd.get("file");
      // No file picked: browsers post an empty part with no name.
      if (!(file instanceof File) || file.name === "") return refuse("file-required");
      return file;
    },
    call: async ({ supabase, ids }, file) => {
      await keepSessionThroughStore(supabase);
      return supabase
        .rpc("add_file", {
          p_project_id: ids.project_id,
          p_name: file.name,
          p_size_bytes: file.size,
          p_content_type: fileType(file),
        })
        .single<NewFile>();
    },
    returns: "value",
    done: async (row, { supabase, ids }, file) => {
      if (!(await store(supabase, row, file))) {
        // The row exists now (storing), so the page's list changed even though the upload didn't
        // finish: refresh it beside the form's message (a post without JavaScript reloads anyway).
        refresh();
        return refuse("upload-failed");
      }
      await addSmallCopy(supabase, ids.project_id, row.file_id, formData.get("small"));
      return { notice: "file-uploaded" };
    },
  });
}

// An owner adds a preview picture to a file that can't show itself (#302, ADR 0074): add_file
// decides, and it is stored as any file is.
export async function addPreview(_state: FormAnswer, formData: FormData): Promise<FormAnswer> {
  return runWorkspaceAction(formData, {
    name: "file preview-add",
    ids: { workspace_id: isUuid, project_id: isUuid, file_id: isUuid },
    page: ({ workspace_id, project_id }) => projectPage(workspace_id, project_id),
    form: ({ file_id }) => projectForms.preview(file_id),
    input: (fd) => {
      const file = fd.get("file");
      if (!(file instanceof File) || file.name === "") return refuse("file-required");
      // add_file refuses it too; this names what a preview can be.
      return IMAGE_TYPES.includes(fileType(file)) ? file : refuse("preview-type-not-allowed");
    },
    call: async ({ supabase, ids }, file) => {
      await keepSessionThroughStore(supabase);
      return supabase
        .rpc("add_file", {
          p_project_id: ids.project_id,
          p_name: file.name,
          p_size_bytes: file.size,
          p_content_type: fileType(file),
          p_preview_of: ids.file_id,
          p_picture: "preview",
        })
        .single<NewFile>();
    },
    returns: "value",
    done: async (row, { supabase, ids }, file) => {
      if (!(await store(supabase, row, file))) {
        refresh();
        return refuse("upload-failed");
      }
      await addSmallCopy(supabase, ids.project_id, row.file_id, formData.get("small"));
      return { notice: "preview-added" };
    },
  });
}

type NewFile = { file_id: string; object_path: string };

/** The bytes of a row add_file just made: stored, then recorded by finish_upload. */
async function store(supabase: Supabase, row: NewFile, file: File): Promise<boolean> {
  if (!(await storeFile(row.object_path, file, fileType(file)))) return false;
  const { error } = await supabase.rpc("finish_upload", { p_file_id: row.file_id });
  if (error) console.warn(`file upload finish failed: code=${error.code} message=${error.message}`);
  return !error;
}

/**
 * The small copy the browser posted beside a picture (ADR 0074 decision 8). The picture is already
 * stored, so a failure here is logged and nothing more: its frame shows the cover.
 */
async function addSmallCopy(supabase: Supabase, projectId: string, ofId: string, small: FormDataEntryValue | null) {
  if (!(small instanceof File) || small.size === 0 || small.size > SMALL_COPY.bytes) return;
  if (!(SMALL_COPY.types as readonly string[]).includes(small.type)) return;
  const { data, error } = await supabase
    .rpc("add_file", {
      p_project_id: projectId,
      p_name: small.name,
      p_size_bytes: small.size,
      p_content_type: small.type,
      p_preview_of: ofId,
      p_picture: "small",
    })
    .single<NewFile>();
  if (error) console.warn(`small copy refused: code=${error.code} message=${error.message}`);
  else if (!(await store(supabase, data, small))) console.warn("small copy not stored");
}

// The uploader (while a member) or an owner deletes a file (issue #62, ADR 0036 decision 5):
// start_delete, as the signed-in member, decides and moves the row to deleting, returning its
// object_path; only then does the secret key remove the object, at that path and nowhere else;
// finish_delete, again as the member, deletes the row once no object is there. A failure after
// start_delete leaves the row deleting: it shows "file missing", and deleting again resumes.
export async function deleteFile(_state: FormAnswer, formData: FormData): Promise<FormAnswer> {
  return runFileDelete(formData, ({ file_id }) => projectForms.file(file_id), "file-deleted");
}

// Removing a preview picture is deleting its file; only the form and the words differ. of_id is the
// deliverable it stands for, which is where the form sits.
export async function removePreview(_state: FormAnswer, formData: FormData): Promise<FormAnswer> {
  const of = field(formData, "of_id");
  return runFileDelete(formData, () => projectForms.preview(of), "preview-removed");
}

function runFileDelete(
  formData: FormData,
  form: (ids: { workspace_id: string; project_id: string; file_id: string }) => string,
  notice: MessageCode,
): Promise<FormAnswer> {
  return runWorkspaceAction(formData, {
    name: "file delete",
    ids: { workspace_id: isUuid, project_id: isUuid, file_id: isUuid },
    page: ({ workspace_id, project_id }) => projectPage(workspace_id, project_id),
    form,
    call: async ({ supabase, ids }) => {
      // Pictures first (ADR 0074): start_delete refuses a file that still has one.
      const refused = await deletePictures(supabase, ids.file_id);
      // Some pictures may be gone already, so the page's list is stale.
      if (refused) refresh();
      return refused ?? supabase.rpc("start_delete", { p_file_id: ids.file_id });
    },
    returns: "value",
    done: async (objectPath, { supabase, ids }) => {
      const failed = () => {
        // The row is deleting now, so the list changed although the delete didn't finish.
        refresh();
        return refuse("file-delete-failed");
      };
      if (typeof objectPath !== "string" || !(await removeFiles([objectPath]))) return failed();
      const { error } = await supabase.rpc("finish_delete", { p_file_id: ids.file_id });
      if (error) {
        console.warn(`file delete finish failed: code=${error.code} message=${error.message}`);
        return failed();
      }
      return { notice };
    },
  });
}

/**
 * Deletes what was made from a file: its small copy, its preview and the preview's small copy,
 * the furthest first. Each as start_delete allows the member. The failed call's answer, or null.
 */
async function deletePictures(supabase: Supabase, fileId: string) {
  const own = await supabase.from("files").select("id").eq("preview_of", fileId);
  if (own.error) return own;
  if (own.data.length === 0) return null;
  // eslint-disable-next-line no-restricted-syntax -- one file's pictures: at most two ids
  const theirs = await supabase.from("files").select("id").in("preview_of", own.data.map((f) => f.id));
  if (theirs.error) return theirs;
  for (const { id } of [...theirs.data, ...own.data]) {
    const started = await supabase.rpc("start_delete", { p_file_id: id });
    if (started.error) return started;
    if (!(await removeFiles([started.data as string]))) return { data: null, error: { message: "delete_incomplete", code: "P0001" } };
    const finished = await supabase.rpc("finish_delete", { p_file_id: id });
    if (finished.error) return finished;
  }
  return null;
}

// A client approves a deliverable or asks for changes (issue #63, spec #48 D6): set_approval, as
// the signed-in member, decides everything (clients of the file's workspace only, stored
// deliverables of active projects only, one current decision per client per file, the comment
// under the text rule) and refuses with a key the mapping turns into the form's message. The
// browser sends a textarea's line breaks as CRLF; they are stored as LF.
export async function setApproval(_state: FormAnswer, formData: FormData): Promise<FormAnswer> {
  return runWorkspaceAction(formData, {
    name: "approval",
    ids: { workspace_id: isUuid, project_id: isUuid, file_id: isUuid },
    page: ({ workspace_id, project_id }) => projectPage(workspace_id, project_id),
    form: ({ file_id }) => projectForms.approval(file_id),
    input: (fd) => {
      const comment = field(fd, "comment").replace(/\r\n/g, "\n");
      return { decision: field(fd, "decision"), comment: comment === "" ? null : comment };
    },
    call: ({ supabase, ids }, input) =>
      supabase.rpc("set_approval", { p_file_id: ids.file_id, p_decision: input.decision, p_comment: input.comment }),
    returns: "nothing",
    done: () => ({ notice: "decision-saved" }),
  });
}

// The type the browser declared, or application/octet-stream when it couldn't tell (an empty type:
// no extension, or one it doesn't know). add_file compares it exactly with ADR 0034's list, which
// refuses application/octet-stream. A browser takes a file's type from the operating system, and
// some systems name a listed format by another type: Windows registers .zip as
// application/x-zip-compressed, and some systems give audio/mp3 for .mp3 (both unverified here:
// no Windows or macOS browser in this session's tests). Those aliases are sent, stored and served
// as the listed type, so the list itself stays ADR 0034's.
const TYPE_ALIASES: Readonly<Record<string, string>> = {
  "application/x-zip-compressed": "application/zip",
  "audio/mp3": "audio/mpeg",
};
function fileType(file: File): string {
  if (file.type === "") return "application/octet-stream";
  return Object.hasOwn(TYPE_ALIASES, file.type) ? TYPE_ALIASES[file.type] : file.type;
}

// finish_upload runs with the member's session after the store, which may take up to its 60 s
// timeout, so the access token must outlast it (ADR 0036, the assumptions). A token with less than
// 90 s left is refreshed first; the refreshed session's cookies are set by the Server Action.
const SESSION_MARGIN_MS = 90_000;
async function keepSessionThroughStore(supabase: Supabase): Promise<void> {
  const { data } = await supabase.auth.getClaims();
  const exp = data?.claims?.exp;
  if (typeof exp === "number" && exp * 1000 - Date.now() > SESSION_MARGIN_MS) return;
  const { error } = await supabase.auth.refreshSession();
  // Not fatal here: add_file still runs with the current token, and an expired one fails there.
  if (error) console.warn(`session refresh before upload failed: code=${error.code}`);
}
