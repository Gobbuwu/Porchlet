# Porchlet

An open-source, self-hosted client portal for freelancers. You deploy your own copy on Vercel (or Netlify) with your own free Supabase project, invite clients into workspaces, and share files with them.

**Status: pre-release (0.x).** Sign-up, workspaces, client invitations, file delivery with approvals, two-factor sign-in and the setup wizard work. Some features have only been tested on a local stack, not on a hosted one, and no outside assessor has reviewed the security. Don't use it for real client data yet. See the [releases](https://github.com/Gobbuwu/Porchlet/releases), the [changelog](CHANGELOG.md) and the open gaps of [M6](docs/milestones/M6.md#7-converge-208) and [M7](docs/milestones/M7.md#18-audit-before-the-next-release).

## Stack

Next.js (App Router, TypeScript) and Supabase (Postgres with Row Level Security, Auth with TOTP 2FA, Storage). See [docs/adr](docs/adr) for why.

## Local development

Needs Node 22 or later and Docker.

```sh
npm ci
npm run db:start              # local Supabase in Docker; prints local URLs and keys
scripts/e2e/write-env.sh      # writes .env.local: local URL, keys (the stack's secret key for invite emails), SITE_URL
scripts/e2e/make-admin.sh     # a fresh local instance admin for E2E, in .env.e2e-admin (replaces the current one)
npm run dev
```

Emails (sign-up confirmation, password reset, invites) go to the local mail catcher at http://127.0.0.1:24324.

Checks: `npm run lint`, `npm run typecheck`, `npm run build`, `npm run test:db` (pgTAP, needs `db:start`) and `npm run test:e2e` (Playwright; needs `db:start`, `.env.local` and `.env.e2e-admin`, then `npm run build`; run `npx playwright install` once; `--project=chromium --project=chromium-cap` adds the invite-cap test, which uses up the admin's hourly invitations, so run `make-admin.sh` again before the next run). CI runs these and more on every PR; see [.github/workflows/ci.yml](.github/workflows/ci.yml) and [ADR 0012](docs/adr/0012-ci-pipeline.md).

## Docs

- Set up your own instance: [docs/setup.md](docs/setup.md) (settings: [docs/settings.md](docs/settings.md))
- Decisions: [docs/adr](docs/adr)
- Milestones: [docs/milestones](docs/milestones)
- Definition of done for 1.0: [docs/definition-of-done-1.0.md](docs/definition-of-done-1.0.md)

## Licence

MIT, see [LICENSE](LICENSE).
