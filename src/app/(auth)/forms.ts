// Keys of the auth forms whose answers show on a page without that form (GLOSSARY.md, ADR 0025).
// The log-out form is on every signed-in page; its answer ("You are signed out.") shows at the top of the
// login page, whose own form has no key (ONLY_FORM).
export const authForms = {
  logOut: "log-out",
} as const;
