#!/usr/bin/env bash
# Self-test for check-supabase-ports.sh (ADR 0030, 0032): it must pass ports below the ephemeral
# range that nothing holds, and fail a port inside the range, a value it can't read, a config with
# no ports, a missing config and a port that something already listens on. Linux only (the gate
# itself skips elsewhere).
set -euo pipefail

if [ "$(uname -s)" != Linux ]; then echo "ok   skipped: not Linux, the gate itself skips there (it never fails here)"; exit 0; fi
script=$(cd "$(dirname "$0")" && pwd)/check-supabase-ports.sh
tmp=$(mktemp -d)
listener=
trap '[ -z "$listener" ] || kill "$listener" 2>/dev/null || true; rm -rf "$tmp"' EXIT
fail=0

expect() { # expect <pass|fail> <description> <config>
  local want=$1 what=$2
  if "$script" "$3" >/dev/null 2>&1; then got=pass; else got=fail; fi
  if [ "$got" = "$want" ]; then echo "ok   $what"; else echo "FAIL $what: expected $want, got $got"; fail=1; fi
}

read -r low _ </proc/sys/net/ipv4/ip_local_port_range
if [ "$low" -le 24399 ]; then echo "FAIL the test needs an ephemeral range starting above 24399 (found $low)"; exit 1; fi

printf '[api]\nport = 24390\n[db]\nport = 24391\n' >"$tmp/good.toml"
expect pass "ports below the ephemeral range that nothing holds pass" "$tmp/good.toml"

printf '[api]\nport = 24390\n[db]\nport = %s\n' "$((low + 1))" >"$tmp/inside.toml"
expect fail "a port inside the ephemeral range fails" "$tmp/inside.toml"

printf '[api]\nport = "env(API_PORT)"\n' >"$tmp/env.toml"
expect fail "a port written as env(...) fails (the check can't know it)" "$tmp/env.toml"

printf '[api]\nenabled = true\n' >"$tmp/none.toml"
expect fail "a config with no ports fails" "$tmp/none.toml"

expect fail "a missing config fails" "$tmp/missing.toml"

python3 -I -c 'import socket,time; s=socket.socket(); s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1); s.bind(("127.0.0.1", 24392)); s.listen(); time.sleep(60)' &
listener=$!
for _ in $(seq 1 50); do grep -qi ":$(printf '%04X' 24392) " /proc/net/tcp && break; sleep 0.1; done
printf '[api]\nport = 24392\n' >"$tmp/used.toml"
expect fail "a port something already listens on fails" "$tmp/used.toml"

exit "$fail"
