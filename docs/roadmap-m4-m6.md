# Roadmap: M3 close to 1.0, at outline level

Step 1 (Specify) outline for each milestone, per [process.md](process.md). Each milestone gets a
spec issue (template "Spec") when it starts: steps 2 to 4 (Clarify, Plan, Checklist) then turn this
outline into numbered user stories, decisions and tickets with acceptance criteria. Nothing here is
built or decided yet unless it links an ADR. Sources: M1 to M3 milestone records,
`docs/siegekit-schedule.md`, `docs/definition-of-done-1.0.md`. Anything marked (unverified) is
carried from those records and must be checked in step 2 or 3.

## M3 close (in progress, spec #48)
Remaining tickets, in order: #61 done; #62 deletes (PR 86); #63 approvals; #64 hostile names (tests
exist, characterization); #55 planted-case CI job; #57 shellcheck and gate self-tests; #65 hosted
rollout and 4 MiB measurement; #66 SiegeKit R3; #67 milestone check. Process change (ADR 0049)
applies from #63 on.

## Error-handling fix (3 PRs, approved earlier, after M3)
Three PRs (E-A, E-B, E-C in earlier plans) that make every failure path map a database or Supabase
error to a short message and a log line. Details sit in the project's re-plan files, not in the
repo (unverified here): step 2 re-reads them and writes the spec before any PR. Includes the deferred
refactors: password-change flag module, Supabase error mapping, E2E test client.

## M4: second factor and remaining features (spec #104, docs/milestones/M4.md)
- **TOTP 2FA** (ADR 0020 era decision D1 in M2.md): enrolment and sign-in challenge pages; `aal2()` and
  restrictive `mfa_ok()` added to every app table in one migration; owner functions and policies
  require AAL2; file actions need AAL2 (spec #48 D13); `profiles` 2FA restrictive policy.
- **Tests:** pgTAP with AAL1 and AAL2 claims for every owner write; race rows unchanged; E2E enrol,
  challenge, wrong code, recovery path (unverified: Supabase's TOTP has no recovery codes; decide in
  step 3 how an owner who loses the device gets back in).
- **Rate limit** on the TOTP verify page fitted to SiegeKit R4 (`code-limit`: at most 100 wrong codes
  a day, NIST SP 800-63B-4).
- **Features still open** (from M2/M3 records, to be confirmed in step 2): "send the email again" for
  invitations; a `/settings` page (already guarded by the proxy); account deletion and what happens to
  an invited email that stays after it.
- **Unverified:** how `aal2()` behaves for sessions created by email links (amr `otp`, ADR 0023).
- **SiegeKit R4** after TOTP merges (local).

## M5: setup wizard and hardening (spec #147, docs/milestones/M5.md)
Changed in step 2: the wizard hashes the server's `RATE_LIMIT_KEY` instead of generating it, and checks migrations instead of the `pg_cron` job (already a migration), ADR 0056.
- **Wizard** (`/setup`, Management API; the proxy's allowed list gains the setup routes): creates the
  bucket (today a migration, ADR 0036), claims the instance admin (today a documented SQL script),
  sets auth settings and templates (password minimum 10, `security_update_password_require_current_password`,
  token refresh limit, invite, confirmation and reset templates, custom SMTP required), generates
  `RATE_LIMIT_KEY` and stores its hash, sets `SITE_URL`, creates the `pg_cron` job and the trigger
  that needs `postgres`, sets the trusted-proxy value.
- **Cleanup of objects with no row** (ADR 0036 consequence): its own ADR, because it widens ADR 0005.
- **Upgrade path:** migrating an instance that has users; operator notice before changes that act on
  existing rows (ADR 0047 marker).
- **Free-plan pause** handling; **alerting** on error rates.
- **Tests:** E2E of the wizard on a throwaway Supabase project only; pgTAP unchanged; access-control
  checks that `/setup` is closed after it locks (R5: outsider and no login, `ffuf`).
- **SiegeKit R5** on local and a preview, fresh throwaway project, set up only through the wizard.

## M6: release 0.1.0 (spec #195, docs/milestones/M6.md)
Changed in step 2: the error-handling fix was done in M4 (#105 to #107, ADR 0042); the lost design doc's lists are rebuilt in the repo (ADR 0060).
- **Release artifacts:** SBOM, checksums, signature or build attestation, archived build inputs
  (definition of done item 8).
- **Documents:** setup guide, settings doc, SECURITY.md (7-day triage), legal files, privacy policy
  template (must say an invited email stays after the invitee deletes their account, unless a
  migration removes it). The lawyer's review was dropped on 2026-12-28 (ADR 0064).
- **Proof:** a fresh deploy made only by following the guide passes CI and the full SiegeKit run
  (R6; hosted email needs custom SMTP for `signup-limit` and `reset-limit`; deployed mode for the
  active checks depends on SiegeKit M2.10; anything still local-only is listed as "not tested on
  deployed"); advisors and code scanning triaged; every unverified item verified or a named gap
  (items 1 to 6).
- **Tests:** the release checks are scripts with self-tests (gate pattern, #57); the guide is tested
  by running it.

## Always
Each milestone ends with a SiegeKit run against a throwaway empty project (misses become
`from-porchlet` issues in SiegeKit; Porchlet weaknesses go to a private advisory) and a Converge
note (step 9) listing each story and decision as met, changed or missing.
