# shellcheck shell=bash
# shellcheck disable=SC2154 # db, work, sql, check, count, wait_for come from scripts/ci/db-race-check.sh
# Issue #148, ADR 0056 decision 5, spec #147 T2 and AC6: two claims of the admin at once. Sourced by
# scripts/ci/db-race-check.sh once moved to supabase/tests/race/ (locked: merged before the code,
# ADR 0049). private.setup_claim_admin is closed to the API roles (the app runs it as postgres
# through the Management API's query endpoint), so both sessions run as postgres. Session 1 claims
# for account A and holds its transaction 2 s; session 2 claims for account B and must be seen
# waiting on the instance row's lock, then refuse with setup-locked. Exactly one claim returns an
# id, the admin is the winner, and setup is locked. Without the row lock the second claim would
# read "not set up" and both would succeed (the last one would win).
setup_a=00000000-0000-4000-a000-0000000000e1
setup_b=00000000-0000-4000-a000-0000000000e2

# One psql session as postgres: claim for $1, hold the transaction $2 seconds, commit. $3 is the
# application_name. An error stops the session (ON_ERROR_STOP) and is part of the output.
setup_claim_session() {
  PGAPPNAME=$3 psql "$db" -X -q -tA -v ON_ERROR_STOP=1 2>&1 <<SQL || true
begin;
select 'claimed=' || private.setup_claim_admin('$1');
select pg_sleep($2);
commit;
SQL
}

setup_race_cleanup() { # restores what the check saved: key hash, admin and setup_completed_at
  sql "update private.instance set admin_user_id = null, setup_completed_at = null;
       delete from private.rate_limit_key;
       delete from auth.users where id in ('$setup_a', '$setup_b');" >/dev/null
  [ -z "${setup_saved_hash:-}" ] || sql "insert into private.rate_limit_key (key_hash) values (decode('$setup_saved_hash', 'hex'));" >/dev/null
  sql "update private.instance set admin_user_id = nullif('${setup_saved_admin:-}', '')::uuid,
         setup_completed_at = nullif('${setup_saved_done:-}', '')::timestamptz;" >/dev/null
}

two_setup_claims() {
  setup_saved_hash=$(sql "select encode(key_hash, 'hex') from private.rate_limit_key")
  setup_saved_admin=$(sql "select admin_user_id from private.instance")
  setup_saved_done=$(sql "select setup_completed_at from private.instance")
  sql "update private.instance set admin_user_id = null, setup_completed_at = null;
       delete from private.rate_limit_key;
       delete from auth.users where id in ('$setup_a', '$setup_b');
       insert into auth.users (id, email, email_confirmed_at) values
         ('$setup_a', 'race-setup-a@example.test', now()), ('$setup_b', 'race-setup-b@example.test', now());
       insert into private.rate_limit_key (key_hash) values (decode(repeat('ab', 32), 'hex'));" >/dev/null
  setup_claim_session race-setup-a@example.test 2 porchlet-race-s1 >"$work/sc1" &
  wait_for porchlet-race-s1 "state = 'active' and query like '%pg_sleep(2)%'" \
    || { echo "FAIL session 1 never reached its sleep"; kill %1 2>/dev/null; wait; setup_race_cleanup; exit 1; }
  setup_claim_session race-setup-b@example.test 0 porchlet-race-s2 >"$work/sc2" &
  local waited=did-not-wait
  if wait_for porchlet-race-s2 "wait_event_type = 'Lock'"; then waited=waited; fi
  wait
  local admin locked_now won refused
  admin=$(sql "select admin_user_id from private.instance")
  locked_now=$(sql "select setup_completed_at is not null from private.instance")
  won=$(count '^claimed=' "$work/sc1" "$work/sc2")
  refused=$(count 'setup-locked' "$work/sc1" "$work/sc2")
  setup_race_cleanup
  check "two claims at once: the second waits, one claim succeeds for its account, the other gets setup-locked, setup is locked" \
    "$([ "$waited" = waited ] && grep -qx "claimed=$setup_a" "$work/sc1" && ! grep -q ERROR "$work/sc1" \
         && grep -q ERROR "$work/sc2" && [ "$won" = 1 ] && [ "$refused" = 1 ] && [ "$admin" = "$setup_a" ] && [ "$locked_now" = t ] && echo true)" \
    "$waited claims=$won setup-locked=$refused admin=$admin locked=$locked_now; session 1: $(tr '\n' ' ' <"$work/sc1"); session 2: $(tr '\n' ' ' <"$work/sc2")"
}
extra_checks+=(two_setup_claims)
