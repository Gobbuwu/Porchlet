# 0058. Unavailable page and health URL

- Status: Accepted (2026-12-06, M5 spec #147 D11, D12; self-reviewed under full autonomy).

## Context

Supabase pauses free projects after a period of inactivity; then, and in any outage, the app shows a generic error. An operator on a $0 budget needs a signal a free uptime monitor can watch.

## Decision

1. When a page's Supabase call fails with a network error or a 5xx, the page renders "This service is unavailable right now. Try again in a few minutes." with status 503 and `Retry-After: 300`, and logs the cause server-side. No detail reaches the browser. What a paused project answers is unverified (V4); network errors and 5xx are covered either way.
2. `GET /api/health` calls `public.setup_locked()` with the publishable key and answers `{"status":"ok"}` (200) or `{"status":"unavailable"}` (503), `Cache-Control: no-store`, nothing else. No session, no Porchlet rate limit (hosts limit it).

## Consequences

The health URL tells anyone whether the database is reachable; it reveals nothing about data. Alerting is the operator's monitor (out of scope: paid alerting, keep-alive pings).
