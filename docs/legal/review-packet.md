# Review packet for a lawyer

> Status: not yet reviewed by a lawyer. v0.1.0 ships with this review as a named gap; the review is required before 1.0. This packet is written by the project's maintainers (not lawyers) to make a review quick. It states facts and asks questions; it draws no legal conclusions. Anything marked "unverified" was not measured.

## 1. What Porchlet is

- A small client portal: a freelancer (the "operator") invites clients to a workspace, shares files, and clients approve or request changes. Next.js app on Supabase (Postgres, Auth, Storage).
- Licence: MIT (`LICENSE`, copyright Dung Le, 2026). Source is public on GitHub (`Gobbuwu/porchlet`).
- **Self-hosted.** Each operator creates their own Supabase project, SMTP account and host (Vercel is the documented path; Netlify also works) and deploys the source. The Porchlet project runs no instance, has no accounts, receives no personal data, and has no analytics or telemetry in the app (grep of `src/`, 2026-12-09).
- Operators are therefore the data controllers for their clients' data; Supabase, the host and the mail provider are the operators' processors. The project is not a processor.
- The project distributes source and release files (source archive, SBOM, third-party notices, checksums, attestations: ADR 0059). It does not distribute binaries or container images. Dependencies are installed by the operator's build from npm.
- The maintainer is one individual with no budget for legal services.

## 2. Files to review

| File | What it is | Status |
|---|---|---|
| `LICENSE` | MIT, includes the usual warranty disclaimer | on main |
| `SECURITY.md` | Reporting channel, 7-day acknowledgement, supported versions, scope, and a **good-faith research statement** (which the lawyer is asked to read closely: Q2). Written in a separate PR (spec #195 D6, ADR 0060 decision 1); refer to it by path | may not be on main yet |
| `docs/legal/privacy-policy-template.md` | Template for operators | this PR |
| `docs/legal/data-inventory.md` | What personal data is stored, where, retention, deletion, processors | this PR |
| Third-party notices | `porchlet-X.Y.Z-third-party-notices.txt` built from the SBOM and each package's licence text for each release (ADR 0059 decision 2, 6); a release file, not a repo file | built by the release script (separate PR) |
| `docs/setup.md` | Operator setup guide (what operators are told to configure, incl. SMTP, region, data location) | separate PR |
| `scripts/ci/licences/exceptions.txt` | The list of production packages whose licence is outside the allowlist, with reasons | separate PR |

Also useful: `docs/adr/0003-licence-mit.md`, ADR 0052 and 0055 (account deletion), ADR 0059 and 0060.

## 3. Production dependency licences

`npm sbom --omit dev --sbom-format cyclonedx --sbom-type application --package-lock-only` (npm 10.9.9) on main commit `75ac5fd` lists 66 production components. All are under permissive licences (MIT, ISC, BSD, Apache-2.0 and similar, per the allowlist in ADR 0059 decision 6; not re-checked line by line for this packet) except these 14, which carry LGPL-3.0-or-later:

| Package | Version | Licence expression in the SBOM |
|---|---|---|
| `@img/sharp-libvips-darwin-arm64` | 1.3.4 | LGPL-3.0-or-later |
| `@img/sharp-libvips-darwin-x64` | 1.3.4 | LGPL-3.0-or-later |
| `@img/sharp-libvips-linux-arm` | 1.3.4 | LGPL-3.0-or-later |
| `@img/sharp-libvips-linux-arm64` | 1.3.4 | LGPL-3.0-or-later |
| `@img/sharp-libvips-linux-ppc64` | 1.3.4 | LGPL-3.0-or-later |
| `@img/sharp-libvips-linux-riscv64` | 1.3.4 | LGPL-3.0-or-later |
| `@img/sharp-libvips-linux-s390x` | 1.3.4 | LGPL-3.0-or-later |
| `@img/sharp-libvips-linux-x64` | 1.3.4 | LGPL-3.0-or-later |
| `@img/sharp-libvips-linuxmusl-arm64` | 1.3.4 | LGPL-3.0-or-later |
| `@img/sharp-libvips-linuxmusl-x64` | 1.3.4 | LGPL-3.0-or-later |
| `@img/sharp-wasm32` | 0.35.5 | Apache-2.0 AND LGPL-3.0-or-later AND MIT |
| `@img/sharp-win32-arm64` | 0.35.5 | Apache-2.0 AND LGPL-3.0-or-later |
| `@img/sharp-win32-ia32` | 0.35.5 | Apache-2.0 AND LGPL-3.0-or-later |
| `@img/sharp-win32-x64` | 0.35.5 | Apache-2.0 AND LGPL-3.0-or-later |

These are the prebuilt native binaries of libvips used by `sharp`. `sharp` itself is Apache-2.0. They enter as optional dependencies of `next` (`next@16.4.6` lists `sharp ^0.35.5` as optional; Next uses it for image optimisation). The operator's build installs only the binary that matches the build platform (unverified which one a given host installs; Vercel is expected to use a linux-x64 one). Porchlet's own code does not import `sharp` (grep of `src/`: unverified beyond that check). The files are **not** in the source archive: they are fetched by `npm ci` on the operator's machine or host.

## 4. Questions for the lawyer

Numbered so answers can be matched.

1. **LGPL-3.0-or-later components.** The 14 packages above are shipped only as npm dependencies, never in Porchlet's source archive. What notice or other obligations apply (a) to the project when it publishes a release with a third-party notices file, and (b) to an operator who deploys, where the binaries sit on the operator's host and the operator's users only interact with the web app over a network? Is a notices file listing them with a licence text enough for (a)? Does anything change for an operator who uses a build service that bundles the binary into a deployed artifact? Should the project say anything more to operators (in `docs/setup.md` or the notices file)?
2. **Good-faith research statement in `SECURITY.md`.** Is the wording adequate and honest for a one-person MIT project? Does it promise more than the project can lawfully promise (for example about third parties' systems, or operators' own deployments), and does it need a scope limit (the project's repository and its code, not operators' live instances)? Is a "safe harbour" statement appropriate from a maintainer who does not own the operators' instances?
3. **Privacy policy template and GDPR / UK GDPR.** Do the sections (who we are, what we collect, purposes and legal basis, recipients, retention, cookies, security, rights, children, changes, contact) fit as a starting point for an operator under GDPR and UK GDPR? What is missing for a small operator (international transfers, processor agreements, records of processing, breach notification, DPO or representative, children's age)? Is it wise to include the legal basis table with placeholders, or better to leave the choice to the operator entirely?
4. **Invited-email retention.** The app keeps an invitation row (with the invited email) after the invitee deletes their account, and after the invitation is accepted or expires, unless an owner deletes an unaccepted one or the operator removes it. The template says so in a fixed sentence and tells the invitee to ask the operator to remove it. Is it acceptable to ship this behaviour with that disclosure, or should the software delete or anonymise the email on account deletion or after a period? (The project will treat the answer as a change request, not as a blocker for anything already released.)
5. **Cookies.** The template says only strictly necessary cookies are used and no consent banner is needed. Is that a reasonable starting statement for the EU and UK (ePrivacy rules), given the four cookies in the data inventory?
6. **Account deletion and retained content.** After an account is deleted, its uploaded files, approvals and comments stay and show as "a former member". Does the template's description cover that adequately, and should operators be told to offer to delete such content on request?
7. **What an MIT project should add.** The MIT licence already carries the "as is" warranty disclaimer. Should the project add anything to `README.md` or `SECURITY.md` (for example a statement that operators are responsible for their own compliance, no legal advice, no warranty of fitness for regulated data), a trademark or name notice, a contribution policy (the project uses a sign-off, DCO), or a code of conduct? Is the copyright line adequate for a project that other people will contribute to?
8. **Sensitive content.** Operators may upload files with sensitive personal data. Should the setup guide or the template warn operators about special-category data, or about regimes such as HIPAA, which Porchlet makes no claim to support?
9. **Jurisdiction.** The maintainer is [MAINTAINER'S COUNTRY]. Does anything about publishing in this country or by an individual change the above (liability, consumer rules for a free project)?

## 5. Open points (for the maintainer)

- **Lawyer not chosen.** v0.1.0 ships without this review as a named gap (decision of the owner, ADR 0060 decision 5 as updated). The review is required before 1.0. Findings will be applied as separate PRs; this packet does not close ticket #202's last acceptance criterion (AC4).
- `SECURITY.md`, `docs/setup.md`, the notices file and the licence exceptions file are in other PRs; re-check the list in section 2 when they merge and update the statuses.
- Data inventory items marked "unverified": Supabase Auth's stored columns and log retention; what the app server's IP means in `auth.sessions`; host log retention; whether quiet instances keep rate-limit rows past a day; whether `private.invitation_sends` and `private.file_uploads` rows of a deleted account are ever cleaned; Have I Been Pwned's own logging.
- Invited-email retention (Q4) is a known property, not a bug fix in progress.
- Which `@img/*` binary each supported host installs is not measured.
- The terms of service are out of scope: operators use their own contracts.
