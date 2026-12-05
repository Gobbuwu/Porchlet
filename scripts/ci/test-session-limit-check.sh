#!/usr/bin/env bash
# Self-test for session-limit-check.sh (ADR 0020), which needs the real Auth server. Here the
# commands it calls (npx, curl, psql) are stubs, so the test shows that the check fails when Auth
# or the database answers wrongly, and passes when they answer right: a sign-in that doesn't set
# not_after near 120 minutes, a refresh that doesn't move it back, and a refresh Auth should have
# refused but didn't.
set -euo pipefail

script=$(cd "$(dirname "$0")" && pwd)/session-limit-check.sh
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
fail=0
mkdir -p "$tmp/bin"

cat >"$tmp/bin/npx" <<'STUB'
#!/usr/bin/env bash
echo '{"API_URL":"http://stub.invalid","PUBLISHABLE_KEY":"pk","SECRET_KEY":"sk","DB_URL":"postgres://stub"}'
STUB
cat >"$tmp/bin/psql" <<'STUB'
#!/usr/bin/env bash
# The check's selects (minutes to not_after) get $STUB_MINUTES; its updates print nothing.
case "$*" in *"select round"*) echo "${STUB_MINUTES:-120}" ;; esac
STUB
cat >"$tmp/bin/curl" <<'STUB'
#!/usr/bin/env bash
case "$*" in
  *"-X DELETE"*) ;;
  *"auth/v1/admin/users"*) echo '{"id":"u-1"}' ;;
  *"grant_type=password"*) echo '{"refresh_token":"r1"}' ;;
  *"grant_type=refresh_token"*)
    n=$(cat "$STUB_DIR/n" 2>/dev/null || echo 0); echo $((n + 1)) >"$STUB_DIR/n"
    expired='{"error_code":"session_expired"}'
    if [ "$n" = 0 ]; then echo '{"refresh_token":"r2"}'; else echo "${STUB_THIRD-$expired}"; fi ;;
esac
STUB
chmod +x "$tmp/bin/"*

run() { # run <description> <pass|fail> [VAR=value ...]
  local what=$1 want=$2; shift 2
  rm -rf "$tmp/state"; mkdir -p "$tmp/state"
  if env PATH="$tmp/bin:$PATH" STUB_DIR="$tmp/state" "$@" "$script" >/dev/null 2>&1; then got=pass; else got=fail; fi
  if [ "$got" = "$want" ]; then echo "ok   $what"; else echo "FAIL $what: expected $want, got $got"; fail=1; fi
}

run "right answers from Auth and the database pass" pass
run "a sign-in or refresh that leaves not_after 60 minutes ahead fails" fail STUB_MINUTES=60
run "a sign-in that leaves not_after 200 minutes ahead fails" fail STUB_MINUTES=200
run "a refresh Auth should have refused but accepted fails" fail 'STUB_THIRD={"refresh_token":"r3"}'
run "an empty answer to the last refresh fails" fail STUB_THIRD=

exit "$fail"
