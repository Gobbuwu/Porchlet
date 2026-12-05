// The project page's forms, by the key their form answers carry (GLOSSARY.md, ADR 0025).
export const projectForms = {
  upload: "upload",
  file: (fileId: string) => `file-${fileId}`,
} as const;
