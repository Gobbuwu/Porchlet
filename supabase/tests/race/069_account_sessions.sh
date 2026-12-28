# shellcheck shell=bash disable=SC2034,SC2154
# Race matrix row for ADR 0069, read by scripts/ci/db-race-check.sh.
rpc='public.end_other_sessions(uuid)'
caller[$rpc]=$owner
for c in member-removal archive; do
  expect[$rpc,$c]="n/a: it ends the caller's own sessions, which belong to no workspace or project"
done
expect[$rpc,row-delete]="n/a: a session that ends meanwhile changes the caller's next call, not this one (private.mfa_ok in 20261228120000_account_sessions.sql); this call can only end sessions of the same account"
