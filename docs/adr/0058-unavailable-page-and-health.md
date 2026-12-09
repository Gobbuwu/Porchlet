# 0058. Unavailable page and health URL

- Status: Accepted (2026-12-06, M5 spec #147 D11, D12; self-reviewed under full autonomy).

## Context

Supabase pauses free projects after a period of inactivity; then, and in any outage, the app shows a generic error. An operator on a $0 budget needs a signal a free uptime monitor can watch.

## Decision

1. When a page's Supabase call fails with a network error or a 5xx, the page renders "This service is unavailable right now. Try again in a few minutes." with status 503 and `Retry-After: 300`, and logs the cause server-side. No detail reaches the browser. What a paused project answers is unverified (V4); network errors and 5xx are covered either way.
2. `GET /api/health` calls `public.setup_locked()` with the publishable key and answers `{"status":"ok"}` (200) or `{"status":"unavailable"}` (503), `Cache-Control: no-store`, nothing else. No session, no Porchlet rate limit (hosts limit it).

## Consequences

The health URL tells anyone whether the database is reachable; it reveals nothing about data. Alerting is the operator's monitor (out of scope: paid alerting, keep-alive pings).

## As built (issue #151)

- One place decides what "unreachable" means: `src/lib/supabase/unavailable.ts` (`isUnavailable`: an Auth network error, or status 0 or 500 and above). The proxy, the pages' session and data calls, `secondFactorStep` and `/api/health` all use it, and it logs the cause (`supabase unavailable: ...`).
- The page is answered by the proxy, not by a Next.js page: a page can't set its own status, and a `NextResponse.rewrite` to this server's own URL failed on `next start --hostname 127.0.0.1` ("Failed to proxy", socket hang up; measured 2026-12-07). The proxy sends the complete document (one nonce'd style, the fixed text) with status 503, `Retry-After: 300`, `Cache-Control: no-store` and the request's CSP. A page whose own call fails after the proxy passed it redirects to `/unavailable`, which the proxy answers the same way.
- A signed-in visitor is no longer taken for a signed-out one when `getClaims` fails with a network error: the proxy answers 503 instead of redirecting to `/login`. A session at AAL1 asks Supabase Auth for its second-factor step on protected pages; an unreachable answer is "unavailable" (503), not "unknown" (the `/mfa` error).
- `/api/health` posts to `public.setup_locked()` with the publishable key and reports `ok` only for status 200, or 404 with PostgREST's `PGRST202` (no such function) while the setup wizard's migration that adds it isn't applied yet (the 404 case can go once it is). Everything else, a 4xx from a gateway included, is `unavailable`. Timeout 5 s. The proxy skips its session check for this path, so a monitor that sends cookies still gets the JSON answer.
- Not covered: an unreachable Supabase during a Server Action or the file download route; they keep their own error answers. A hosted project that is paused (V4) is unmeasured; if it answers 4xx, the page shows the old behaviour for it.
