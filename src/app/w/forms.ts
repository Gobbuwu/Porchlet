// The workspaces list's forms, by the key their form answers carry (GLOSSARY.md, ADR 0025). Used by
// the page and by createWorkspace (./actions.ts). An answer with no key (a malformed workspace id
// from any workspace action) shows at the top.
export const workspacesForms = {
  createWorkspace: "create-workspace",
} as const;
