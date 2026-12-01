"use server";

import { GENERIC_ERROR } from "@/lib/auth/messages";
import { ONLY_FORM, type FormAnswer } from "@/lib/form-answer";
import { isInviteToken } from "@/lib/invites";
import { refuse, runWorkspaceAction } from "@/lib/workspace-action";
import { workspacePage } from "@/lib/workspaces";

// A signed-in person accepts an invitation with the token from the link (ADR 0024). Opening the
// link only shows the page; this POST accepts, so a mail scanner or a prefetch can't (threat T6).
// accept_invitation checks that the token is current and is for this account's confirmed address.
// A workspace action (ADR 0041) whose ID is the token: a malformed one answers /invite.
export async function acceptInvite(_state: FormAnswer, formData: FormData): Promise<FormAnswer> {
  return runWorkspaceAction(formData, {
    name: "invite accept",
    ids: { token: isInviteToken },
    malformed: { page: "/invite", error: "invite-invalid" },
    page: ({ token }) => `/invite?${new URLSearchParams({ token })}`,
    form: ONLY_FORM,
    call: ({ supabase, ids }) => supabase.rpc("accept_invitation", { p_token: ids.token }),
    returns: "value",
    done: (workspaceId) =>
      typeof workspaceId === "string"
        ? { to: workspacePage(workspaceId), notice: "joined-workspace" }
        : refuse(GENERIC_ERROR),
  });
}
