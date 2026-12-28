// The settings page's forms, by the key their form answers carry (GLOSSARY.md, ADR 0025). Used by the
// page and by its actions (./actions.ts). An answer with no key shows at the top.
export const settingsForms = {
  /** "Set up two-factor sign-in": the name of a new authenticator. */
  setup: "setup",
  /** "Turn on": the code from the authenticator being set up. */
  confirm: "confirm",
  /** "Save display name" (issue #267). */
  displayName: "display-name",
  /** "End session" (ADR 0069). */
  sessions: "sessions",
  /** "Delete my account" (ADR 0052). */
  deleteAccount: "delete-account",
  /** "Remove" on one authenticator (its factor id). */
  factor: (factorId: string) => `factor-${factorId}`,
} as const;

/** The choice that ends every session but this one. */
export const ALL_SESSIONS = "all";

/** The longest name of an authenticator, in characters. */
export const NAME_MAX = 40;
