# Local load smoke test (issue 240)

Local stack only. `smoke.js` refuses any `BASE_URL` that is not `127.0.0.1` or `localhost`, and the
seed script refuses a non-loopback Supabase URL: never run this against a hosted project (free-plan limits).

```sh
npx supabase start -x realtime,imgproxy,postgres-meta,studio,edge-runtime,logflare,vector,supavisor
scripts/e2e/write-env.sh && echo BREACHED_PASSWORD_CHECK=off >> .env.local
scripts/e2e/make-admin.sh && npm run build && npm start &
set -a; . ./.env.local; set +a
COOKIE=$(node scripts/dev/load/seed-and-cookie.mjs)   # one workspace, 20 projects, one client session
k6 run -e COOKIE="$COOKIE" -e WID=00000000-0000-4000-c000-000000000001 -e PID=<a project id> scripts/dev/load/smoke.js
```

The script ramps to 10, 100 then `MAX_VUS` (default 500) virtual users, each loop reading `/api/health`,
`/login`, `/w`, the workspace page and a project page (the last three as the client). Thresholds:
under 1% failures, p95 under 1.5 s. All users share one session cookie, which is enough for read load.
