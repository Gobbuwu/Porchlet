# Hosted feature check (ticket #207)

A check of the features in [docs/requirements.md](../../docs/requirements.md) against a **deployed** instance: a Netlify Deploy Preview or a Vercel preview, both on the Supabase project `porchlet-test`. It needs no mail, no secret key and no database access: the accounts are made beforehand by SQL, and everything else goes through the site's own pages. It is not part of CI, and `playwright.config.ts` does not collect these `*.hosted.ts` files. Never point it at an instance with real users.

## Before a run

1. The deployment has the five variables of [docs/setup.md](../../docs/setup.md) step 6 (`SUPABASE_SECRET_KEY` included: invitations and files use it) **in the environment the preview reads**, and was built after they were set.
2. The deployment can be opened without logging in to the host. For a protected Vercel preview, set `HOSTED_BYPASS` to the project's Protection Bypass for Automation secret.
3. `porchlet-test` has every migration and the Auth settings of [docs/settings.md](../../docs/settings.md), and the deployment's `RATE_LIMIT_KEY` is the one whose hash the database holds (the end of `hosted-check-setup.sql` says how to store it).
4. Run `hosted-check-setup.sql` in the SQL editor. **Before every run**: a run uses accounts up (one deletes itself) and invitations. The two SQL files and `creds.json` are kept outside the repository (the maintainer holds them). The setup SQL makes confirmed accounts with bcrypt hashes, makes one the instance admin and locks setup; `creds.json` holds their passwords as `{"admin": {"email", "password"}, "browsers": {"chromium" | "firefox" | "webkit": {"client", "outsider", "leaver"}}}`, each of those three an `{"email", "password"}` too.
5. Wait 10 minutes after a previous run from the same address: the run makes wrong logins and password changes on purpose, and the limits are per address.

## Run

```sh
npm ci
npx playwright install chromium firefox webkit
HOSTED_URL=https://<preview address> HOSTED_CREDS=/path/to/creds.json \
  npx playwright test -c e2e/hosted/playwright.hosted.config.ts
```

In PowerShell set the two variables first (`$env:HOSTED_URL = "..."`). Optional: `HOSTED_CHANNEL=chrome` uses an installed Chrome for the `chromium` project (`HOSTED_EXECUTABLE` takes a path), `HOSTED_IGNORE_TLS=1` skips certificate checks in WebKit (M5.md #156, on Windows; say so in the record). `--project=chromium` runs one browser.

The invite link on a preview carries the deployment's `SITE_URL`, which may be another address; the check opens the link's path on `HOSTED_URL`.

`flow.hosted.ts` is one story in steps: a failed step skips the rest of that browser. After a failure, run the setup SQL again. When the last run is done, run `hosted-check-cleanup.sql`: it removes the check's accounts and workspaces and puts back the instance admin and setup lock it found.

## Speed

`speed.hosted.ts` runs with the rest (Chromium only) and prints LCP, CLS, INP and the time until an uploaded 4 MiB picture shows, on an emulated phone (M7.md, #309). It fails nothing: it is a record.

## Coverage

"covered" means a hosted spec exercises the requirement as far as the note says. "local-only" means only the local suite proves it: it needs mail, a key, the database or a fault, or would use up a limit. "n/a" means it is not behaviour of a deployed site.

| Milestone | covered | local-only | n/a |
|---|---|---|---|
| M0 | 0 | 1 | 5 |
| M1 | 9 | 4 | 0 |
| M2 | 8 | 3 | 0 |
| M3 | 16 | 5 | 1 |
| M4 | 11 | 1 | 3 |
| M5 | 2 | 8 | 6 |
| Audit | 5 | 1 | 5 |
| M7 | 10 | 0 | 1 |
| **Total (105)** | **61** | **23** | **21** |

| ID | Hosted | Spec and note, or the reason |
|---|---|---|
| M0-US1 | n/a | how the repository was started |
| M0-US2 | n/a | CI |
| M0-US3 | n/a | repository ruleset |
| M0-US4 | local-only | database grants; pgTAP |
| M0-US5 | n/a | repository files |
| M0-US6 | n/a | CI |
| M1-US1 | local-only | confirmation mail |
| M1-US2 | covered | `flow.hosted.ts`: login; wrong password in `rate-limit`. An unconfirmed account needs sign-up mail |
| M1-US3 | covered | `flow.hosted.ts` |
| M1-US4 | local-only | reset mail |
| M1-US5 | local-only | reads the profile row with the user's token; needs the Supabase URL and key |
| M1-US6 | covered | `public.hosted.ts`: signed-out redirect; the open-redirect refusals in `flow` |
| M1-US7 | covered | `public.hosted.ts`: headers and CSP nonce. The build-asset test is expected to fail on Netlify (M2.md section 16, Gaps) |
| M1-US8 | covered | `rate-limit.hosted.ts`: Porchlet's limit. Supabase Auth's own 429 needs mail |
| M1-US9 | covered | `flow.hosted.ts`: at password change. Sign-up, reset and login need mail or an account set up with a listed password |
| M1-US10 | local-only | 12 hours and 2 hours idle; needs database access |
| M1-US11 | covered | `rate-limit.hosted.ts`: the per-account limit. The per-address limit would use up the run's own logins |
| M1-US12 | covered | `flow.hosted.ts` |
| M1-US13 | covered | `flow.hosted.ts`: login and logout with JavaScript off |
| M2-US1 | covered | `flow.hosted.ts` |
| M2-US2 | covered | `flow.hosted.ts` |
| M2-US3 | local-only | invite mail to a new address |
| M2-US4 | covered | `flow.hosted.ts` |
| M2-US5 | covered | `flow.hosted.ts` |
| M2-US6 | covered | `flow.hosted.ts` |
| M2-US7 | covered | `flow.hosted.ts`: wrong account and used link. Expiry needs database access |
| M2-US8 | covered | `flow.hosted.ts` |
| M2-US9 | covered | `flow.hosted.ts` |
| M2-US10 | local-only | 20 invitations an hour: would spend the cap the other steps need |
| M2-US11 | local-only | confirmation mail |
| M3-US1 | covered | `flow.hosted.ts` |
| M3-US2 | covered | `flow.hosted.ts` |
| M3-US3 | covered | `flow.hosted.ts`: name, size, kind |
| M3-US4 | covered | `flow.hosted.ts` |
| M3-US5 | covered | `flow.hosted.ts`: one non-ASCII name; the 16 hostile names need the secret key |
| M3-US6 | covered | `flow.hosted.ts` |
| M3-US7 | covered | `flow.hosted.ts` |
| M3-US8 | covered | `flow.hosted.ts` |
| M3-US9 | covered | `flow.hosted.ts` |
| M3-US10 | covered | `flow.hosted.ts` |
| M3-US11 | covered | `flow.hosted.ts`: size and type refusals. Quota and rate would need 200 MB or 31 uploads |
| M3-US12 | covered | `flow.hosted.ts` |
| M3-US13 | local-only | needs a cut-off upload or delete; fault injection and the secret key |
| M3-US14 | local-only | 200 MB quota |
| M3-US15 | local-only | 30 uploads an hour |
| M3-US16 | covered | `flow.hosted.ts`: through the app. Direct Supabase calls need the URL and key |
| M3-US17 | covered | `flow.hosted.ts`: the buttons are not offered. The database's own refusals are pgTAP |
| M3-US18 | covered | `flow.hosted.ts` |
| M3-US19 | covered | `flow.hosted.ts` |
| M3-US20 | local-only | direct Storage calls need keys |
| M3-US21 | local-only | needs a changed bucket |
| M3-US22 | n/a | SiegeKit run |
| M4-US1 | covered | `flow.hosted.ts` |
| M4-US2 | covered | `flow.hosted.ts`: after the password. After an emailed link needs mail |
| M4-US3 | covered | `flow.hosted.ts` |
| M4-US4 | covered | `flow.hosted.ts`: refused without two-factor, then allowed. Each action's database rule is pgTAP |
| M4-US5 | covered | `flow.hosted.ts` |
| M4-US6 | local-only | 101 wrong codes |
| M4-US7 | n/a | operator script run against the database |
| M4-US8 | covered | `flow.hosted.ts`: to an existing account, which needs no mail |
| M4-US9 | covered | `flow.hosted.ts` |
| M4-US10 | covered | `flow.hosted.ts` |
| M4-US11 | covered | `flow.hosted.ts`: instance admin. A non-admin owner is pgTAP |
| M4-US12 | n/a | refactor |
| M4-US13 | covered | `flow.hosted.ts` |
| M4-US14 | covered | `flow.hosted.ts`: the refusals and the download headers |
| M4-US15 | n/a | SiegeKit run |
| M5-US1 | local-only | setup needs an unclaimed instance and a Supabase access token |
| M5-US2 | local-only | as US1 |
| M5-US3 | local-only | as US1 |
| M5-US4 | local-only | as US1 |
| M5-US5 | local-only | as US1, and sign-up mail |
| M5-US6 | covered | `public.hosted.ts` |
| M5-US7 | local-only | as US1 |
| M5-US8 | n/a | operator script |
| M5-US9 | n/a | operator script |
| M5-US10 | local-only | needs Supabase unreachable |
| M5-US11 | covered | `public.hosted.ts`: 200. The 503 needs Supabase unreachable |
| M5-US12 | local-only | fault injection |
| M5-US13 | n/a | CI gate |
| M5-US14 | n/a | race check |
| M5-US15 | n/a | the record of hosted checks |
| M5-US16 | n/a | SiegeKit run |
| AU-US1 | n/a | operator documents |
| AU-US2 | n/a | CI |
| AU-US3 | local-only | as M5-US1; a fresh deploy by the setup guide runs it on a host |
| AU-US4 | covered | `flow.hosted.ts` |
| AU-US5 | covered | `public.hosted.ts`: the page for an unknown address; `flow.hosted.ts`: titles and "Log out". The page for a failed query needs fault injection |
| AU-US6 | covered | `flow.hosted.ts`: withdrawing an invitation and deleting a workspace. The other actions' steps are pressed through, not checked |
| AU-US7 | covered | `flow.hosted.ts`. That the stored bytes are gone needs the secret key |
| AU-US8 | n/a | operator script |
| AU-US9 | n/a | the local stack's rights |
| AU-US10 | n/a | a document |
| AU-US11 | covered | `flow.hosted.ts` |
| M7-US1 | covered | `flow.hosted.ts` |
| M7-US2 | covered | `flow.hosted.ts` |
| M7-US3 | covered | `flow.hosted.ts` |
| M7-US4 | covered | `flow.hosted.ts` |
| M7-US5 | covered | `flow.hosted.ts`: adding. Removing and the small copy are in `e2e/previews.spec.ts` |
| M7-US6 | covered | `flow.hosted.ts` |
| M7-US7 | covered | `flow.hosted.ts` |
| M7-US8 | covered | `public.hosted.ts` |
| M7-US9 | covered | `flow.hosted.ts`: phone width and, in other steps, JavaScript off. Timing, keyboard and reduced motion are in the local suite |
| M7-US10 | covered | `flow.hosted.ts` |
| M7-US11 | n/a | CI |
