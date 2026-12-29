# shellcheck shell=bash disable=SC2034,SC2154
# Race matrix row for ADR 0072, read by scripts/ci/db-race-check.sh.
rpc='public.record_identity_check(text)'
caller[$rpc]=$owner
for c in "${conflicts[@]}"; do
  expect[$rpc,$c]="n/a: it belongs to no workspace; only the server calls it, with its key, for the caller's own account (ADR 0072)"
done
