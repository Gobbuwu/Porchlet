// Small helpers shared by the workspace pages and their Server Actions (M2 PR 2).

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** True for a uuid in its canonical text form, the only ids the database hands out. */
export function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID.test(value);
}

export function workspacePage(workspaceId: string): string {
  return `/w/${workspaceId}`;
}

export function peoplePage(workspaceId: string): string {
  return `${workspacePage(workspaceId)}/people`;
}

export function settingsPage(workspaceId: string): string {
  return `${workspacePage(workspaceId)}/settings`;
}

export function projectPage(workspaceId: string, projectId: string): string {
  return `/w/${workspaceId}/p/${projectId}`;
}

/** A file's download route (src/app/files/[id]/route.ts, ADR 0036 decision 4). */
export function fileDownload(fileId: string): string {
  return `/files/${fileId}`;
}

/**
 * True when a (trimmed) name is empty or longer than `max`. Counted in code points, as the
 * database's text rule does (workspaces 1 to 80, projects 1 to 120). The rule refuses more (hidden
 * and control characters, ADR 0046); that refusal comes back as a check violation, answered with
 * the same message through CHECK_ERRORS (src/lib/db-errors.ts).
 */
export function nameProblem(name: string, max: number): boolean {
  const length = [...name].length;
  return length < 1 || length > max;
}
