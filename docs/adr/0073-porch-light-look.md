# 0073. The Porch light look: dark only, two typefaces, a lamp as the only accent

- Status: Accepted (2026-12-30, Gobbu picked "Porch light" from three working wireframes and answered "all yes" to the six questions behind this record; spec [#299](https://github.com/Gobbuwu/Porchlet/issues/299), D1 to D5, D18, D19). Amended the same day, before any code: decisions 1 and 5 changed, 8 and 9 added, after Gobbu tried a clickable drawing ("looks great. i like it").

## Context

Porchlet's pages are browser defaults: 101 lines of CSS, the system font, one narrow column. Gobbu's first look at a redesign called a quiet light theme "too bland and AI generated", asked for one that looks "expensive and impressive", and prefers dark.

What limits the look:

- The security policy allows styles from Porchlet's own files or with the request's nonce (ADR 0014), so a `style` attribute is blocked.
- Fonts and pictures come from Porchlet only (`font-src 'self'`, `img-src 'self' blob: data:`).
- Porchlet is self-hosted on free plans, so weight is the operator's bandwidth too.

## Decision

1. **The scene.** A lamp on a dark plaster wall lights what is under it. It is two still pictures of one wall, lamp on and lamp off, and the page fades between them. It appears where a client reviews a file, on `/`, on `/login` and on the two-factor step of logging in; on the last three the lamp hangs over a door. Other pages use the colours and type without it.
2. **Dark only.** `color-scheme: dark`, and no light rules. A light version is a later spec.
3. **Colours** are named once in `globals.css`. Contrast on the page and raised backgrounds, computed with WCAG's formula:

   | Name | Value | On `#070605` | On `#14110e` |
   |---|---|---|---|
   | Text | `#f6ece0` | 17.4 | 16.1 |
   | Second text | `#c0b3a5` | 9.9 | 9.2 |
   | Link | `#ffd9a8` | 15.2 | 14.1 |
   | Light (main button; its text is `#241305`, 14.8) | `#ffe6c4` | 16.7 | 15.6 |
   | Borders of fields and buttons | `#8a7c6d` | 5.0 | 4.6 |
   | Error | `#ff9d8a` | 10.1 | 9.4 |
   | Success | `#a8d8a0` | 12.5 | 11.6 |
   | Focus ring | `#7db4ff` | 9.5 | 8.8 |

   Text is at least 16px and 7:1 (WCAG's AAA level), because a dark page is harder to read for some people and there is no light one to switch to.
4. **One accent.** The lamplight fills the one main action on a page. Workspaces don't pick a colour: the client's work brings it.
5. **Two typefaces**, both under the SIL Open Font License and kept in the repo with their licences: Libre Caslon Display for headings and names, Hanken Grotesk (variable) for everything else. Their Latin files are 24 KB and 35 KB. Headings in Mona Sans, the first choice, "look out of place" (Gobbu). `next/font/google` would also serve them from Porchlet, but fetches them during the build, and a self-hoster's build shouldn't need a font host.
6. **Weight limits per page**, checked in CI: 165 KB of JavaScript and 15 KB of CSS (gzip), 80 KB of fonts, 60 KB of scene pictures. Today's public pages load 147 to 151 KB of JavaScript and 0.5 KB of CSS (measured 2026-12-30, `main` 22acd93, local production build). The wireframe's lamp on and lamp off pictures are 26 KB and 7 KB at desktop size, 29 KB and 8 KB for a phone.
7. **No `style` attributes in `src`**: a lint rule, because the browser drops them without failing a test.
8. **Projects are framed pictures.** Each project hangs in a wooden frame that holds its newest file's small copy (ADR 0074), or its cover. A project without files is an empty frame that says so. People and settings sit in bordered cards. The first drawing, a plain list, "looks empty" (Gobbu).
9. **Every button has a visible edge**: the main one is filled, the others and the page menu have the 1px border above. Links inside text stay links.

## Options not taken

- **Instrument** (a machined device with a large approve key) and **Sealed** (prints on leather with a wax seal): Gobbu chose this one.
- **A live 3D scene**: heavier than every other part of the page together, and two pictures give the same moment.
- **A component library**: Porchlet has few controls, and a library's styles would need the policy loosened or a build step.

## Consequences

- People who read light pages better have no choice yet. The text size and contrast above are the mitigation; a light version is the fix.
- `e2e/button-colours.spec.ts` expects one colour for every button, so a test-only PR changes it before the code.
- The scene pictures' source scripts go in the repo, so that anyone can render them again.
