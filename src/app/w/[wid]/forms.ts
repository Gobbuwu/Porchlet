// The workspace page's forms, by the key their form answers carry (GLOSSARY.md, ADR 0025). The page
// names the forms it shows with these keys, and its actions (../actions.ts) answer with them, so
// a refusal lands on the form that was posted, or at the top when that form is no longer shown.
export const workspaceForms = {
  createProject: "create-project",
  invite: "invite",
  leave: "leave",
  renameWorkspace: "rename-workspace",
  deleteWorkspace: "delete-workspace",
  rename: (projectId: string) => `rename-${projectId}`,
  status: (projectId: string) => `status-${projectId}`,
  member: (userId: string) => `member-${userId}`,
  invitation: (invitationId: string) => `invitation-${invitationId}`,
  resend: (invitationId: string) => `resend-${invitationId}`,
} as const;
