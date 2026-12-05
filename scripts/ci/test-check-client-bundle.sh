#!/usr/bin/env bash
# Self-test for check-client-bundle.sh: it must pass a bundle with no secret key prefix and fail a
# bundle that has one (also in a nested file), a missing or empty bundle (a build-layout change must
# not turn the check into a silent pass), and a bundle with no .js files at all.
set -euo pipefail

script=$(cd "$(dirname "$0")" && pwd)/check-client-bundle.sh
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
fail=0

expect() { # expect <pass|fail> <description> <dir>
  local want=$1 what=$2
  if "$script" "$3" >/dev/null 2>&1; then got=pass; else got=fail; fi
  if [ "$got" = "$want" ]; then echo "ok   $what"; else echo "FAIL $what: expected $want, got $got"; fail=1; fi
}

mkdir -p "$tmp/clean/chunks"
echo 'console.log("hello")' >"$tmp/clean/chunks/app.js"
expect pass "a bundle with no secret key prefix passes" "$tmp/clean"

mkdir -p "$tmp/leak/chunks/deep"
echo 'console.log("hello")' >"$tmp/leak/chunks/app.js"
echo 'const k = "sb_secret_abc123"' >"$tmp/leak/chunks/deep/page.js"
expect fail "a nested .js file with sb_secret_ fails" "$tmp/leak"

mkdir -p "$tmp/empty"
expect fail "an empty bundle directory fails" "$tmp/empty"
expect fail "a missing bundle directory fails" "$tmp/nope"

mkdir -p "$tmp/nojs"
echo 'sb_secret_abc' >"$tmp/nojs/readme.txt"
expect fail "a directory with no .js files fails" "$tmp/nojs"

exit "$fail"
