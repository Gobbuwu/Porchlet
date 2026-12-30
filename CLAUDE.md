@AGENTS.md

# Porchlet: rules for Claude sessions

Porchlet is a self-hosted client portal (Next.js + Supabase). It also serves as a test target for
SiegeKit. The owner is Gobbu (`Gobbuwu`). Decisions live in `docs/adr`, milestone records in
`docs/milestones/Mx.md`, the 1.0 bar in `docs/definition-of-done-1.0.md`.

## Commands

Node 22 or later (`.nvmrc`), Docker for the local Supabase stack.

```sh
npm ci
npm run lint          # ESLint, warnings fail
npm run typecheck     # next typegen + tsc
python3 -I scripts/ci/lock-lint/test.py && python3 -I scripts/ci/lock-lint/lint.py \
  --baseline scripts/ci/lock-lint/baseline.txt supabase/migrations/*.sql   # lock lint (ADR 0044)
python3 -I scripts/ci/migration-gate/test.py && python3 -I scripts/ci/migration-gate/gate.py \
  --base origin/main   # migrations on main never change; data changes marked (ADR 0047)
npm run build
scripts/ci/check-client-bundle.sh .next/static   # no secret key in the browser bundle

# Database (pgTAP) on the local stack
scripts/ci/check-supabase-ports.sh   # CI runs it first (Linux): Supabase ports must sit below the ephemeral range (ADR 0030)
npx supabase db start
npx supabase db lint --schema public,private --level warning --fail-on warning
npm run test:db 2>&1 | tee /tmp/pgtap.log
scripts/ci/db-count-check.sh /tmp/pgtap.log       # cross-checks the pgTAP and table counts
scripts/ci/db-race-check.sh                    # two-session race checks and the race matrix (ADR 0044)

# E2E: full stack minus unused services (keeps Auth, REST, Storage and Mailpit)
npx supabase start -x realtime,imgproxy,postgres-meta,studio,edge-runtime,logflare,vector,supavisor
scripts/e2e/write-env.sh         # rewrites .env.local (URL, keys incl. local secret key, RATE_LIMIT_KEY, SITE_URL)
scripts/e2e/make-admin.sh        # fresh instance admin (.env.e2e-admin); re-run before each E2E run
scripts/ci/session-limit-check.sh  # session limits against the real Auth server
npm run build && npx playwright test --project=chromium --project=chromium-cap  # -cap: invite cap, runs last
scripts/e2e/make-admin.sh && npx playwright test --config scripts/ci/page-weight/playwright.config.ts \
  && python3 -I scripts/ci/page-weight/check.py --app src/app --measure page-weight-out   # page weight (D18)
scripts/ci/check-secret-key-use.sh   # secret key only in src/lib/supabase/admin.ts (ADR 0005)
```

CI (`.github/workflows/ci.yml`) runs all of these plus Firefox and WebKit E2E, Node 22/24/26 builds,
DCO, gitleaks, npm audit, OSV-Scanner, CodeQL and Semgrep. 14 checks are required on `main`.

Cloud or sandbox tips:
- Image pulls blocked (ghcr/ECR): `export SUPABASE_INTERNAL_IMAGE_REGISTRY=docker.io`. On Docker
  Hub 429s, add `{"registry-mirrors":["https://mirror.gcr.io"]}` to `/etc/docker/daemon.json`.
- No Firefox/WebKit download: set `PW_CHROMIUM_PATH` to a preinstalled Chromium and let CI run the
  other two engines.
- No outbound internet: run `echo BREACHED_PASSWORD_CHECK=off >> .env.local` after each
  `write-env.sh` (it rewrites the file).
- Stop the app with `fuser -k 3000/tcp` (`pkill "next start"` misses `next-server`).

## Rules

- **Evidence.** Never guess. Back each key claim with a test, a measurement or a cited source;
  label the rest "unverified", and verify every unverified item in a PR before it merges.
- **Root causes.** Fix the cause and the whole class of failure, not one instance. Never re-run a
  flaky test to make it pass; find out why it fails. Don't weaken or skip a test or CI gate.
- **Repeat mistakes become checks** (ADR 0065). When a mistake is likely to happen again, add a lint rule,
  type or test that catches it, with an error message that says how to fix the cause.
- **Comments** explain why, never what the code does (new or changed code only). If a comment asks people
  not to do something, replace it with a check where possible.
- **One PR per change**, CI green before merge, squash merge only. Run `/code-review` on the PR's
  diff and fix real findings before merging. Ask the owner before merging unless they said otherwise.
- **No force-pushes, no direct pushes to `main`.** The `main` ruleset enforces both.
- **DCO.** Every commit needs a sign-off matching its author exactly. Set the author repo-locally
  (`git config user.name "Dung Le"`, `git config user.email
  "347100038+Gobbuwu@users.noreply.github.com"`) and commit with
  `--trailer "Signed-off-by: Dung Le <347100038+Gobbuwu@users.noreply.github.com>"`.
  Don't use `-s`: it signs as the committer, which differs in cloud sessions.
- **Spec-driven, 9 steps** (ADR 0049, `docs/process.md`, `docs/constitution.md`): tests merge in a
  test-only PR under `locked/` folders before any code; the code PR only `git mv`s them to live folders.
- **Decisions** go in a new ADR in `docs/adr`; update the milestone's `docs/milestones/Mx.md`.
- **Dependencies** are pinned exactly; review each new one before adding it.
- **Secrets** never go in the repo, commits, logs or chat. Only `NEXT_PUBLIC_*` values may reach
  the browser; the Supabase secret key is server-only.
- **Security testing** runs only against the local stack or a throwaway Supabase project, never
  real users' data.
- **Weak spots in Porchlet** are reported privately (a GitHub security advisory), never in a
  public issue, PR or commit message.
- **SiegeKit** (`Gobbuwu/SiegeKit`) is read-only from here: report its bugs as issues labelled
  `from-porchlet`, and never push or open PRs there.

## Agent skills

### Issue tracker

Issues live in GitHub Issues for `Gobbuwu/Porchlet`, via the `gh` CLI. Exceptions: weak spots go in a private
security advisory, SiegeKit bugs go to `Gobbuwu/SiegeKit` (see Rules). See `docs/agents/issue-tracker.md`.

### Triage labels

The five default labels: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: a root `GLOSSARY.md` (created when needed) plus `docs/adr/`. See `docs/agents/domain.md`.
