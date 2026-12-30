#!/usr/bin/env bash
# Locked test (ADR 0049) for issue #197 AC1, spec #195 US3, D5, ADR 0059 decision 5, threat T1.
#
# The spec has no "checksums only" flag, so the contract is about order and output:
# scripts/release/verify-release.sh <dir> runs the checksum step FIRST (sha256sum -c SHA256SUMS in
# <dir>) and only then the attestation step (`gh attestation verify <file> --repo Gobbuwu/porchlet`
# per file).
#  - A checksum failure (a changed byte, a missing file) exits non-zero, prints the file's name, does
#    not print "checksums ok", and never starts the attestation step (gh is not called).
#  - A clean set prints a line `checksums ok` and goes on to the attestation step. The test puts a
#    fake `gh` first on PATH that records its call and fails, so no network is used; the clean case
#    asserts the `checksums ok` line and that the script got as far as calling gh, not the exit code.
# The attestation step itself is checked on the real v0.1.0-rc.1 run (spec T2), not here.
# It prints "FAIL <check>" per failing check and exits non-zero.
set -uo pipefail

root=$(git rev-parse --show-toplevel)
script=$root/scripts/release/verify-release.sh
fail=0
check() { # check <description> <true|false> [detail]
  if [ "$2" = true ]; then echo "ok   $1"; else echo "FAIL $1${3:+ ($3)}"; fail=1; fi
}

if [ ! -x "$script" ]; then
  echo "FAIL scripts/release/verify-release.sh exists and is executable"
  exit 1
fi

tmp=$(mktemp -d)
# shellcheck disable=SC2317,SC2329 # runs through the EXIT trap
cleanup() { rm -rf "$tmp"; }
trap cleanup EXIT

mkdir -p "$tmp/bin"
cat >"$tmp/bin/gh" <<SH
#!/bin/sh
echo "\$@" >>"$tmp/gh-calls"
echo "gh: offline test shim" >&2
exit 1
SH
chmod +x "$tmp/bin/gh"

names=(porchlet-1.2.3-source.tar.gz porchlet-1.2.3-sbom.cdx.json porchlet-1.2.3-build-inputs.json porchlet-1.2.3-third-party-notices.txt)
mkrelease() { # mkrelease <dir>
  mkdir -p "$1"
  head -c 4096 /dev/urandom >"$1/${names[0]}"
  printf '{"bomFormat":"CycloneDX","specVersion":"1.5"}\n' >"$1/${names[1]}"
  printf '{"tag":"v1.2.3"}\n' >"$1/${names[2]}"
  printf 'alpha 1.0.0 MIT\n' >"$1/${names[3]}"
  (cd "$1" && sha256sum "${names[@]}" >SHA256SUMS)
}
run() { # run <dir>: sets $out, $rc, and whether gh was called
  rm -f "$tmp/gh-calls"
  out=$(PATH="$tmp/bin:$PATH" timeout 60 "$script" "$1" 2>&1) && rc=0 || rc=$?
  ghcalled=false; [ -e "$tmp/gh-calls" ] && ghcalled=true
}

# A clean set passes the checksum step.
mkrelease "$tmp/clean"
run "$tmp/clean"
check "a clean set prints 'checksums ok'" "$(grep -qx 'checksums ok' <<<"$out" && echo true)" "$(tail -3 <<<"$out" | tr '\n' ' ')"
check "a clean set goes on to the attestation step (gh is called)" "$([ "$ghcalled" = true ] && echo true)"

# A changed byte, in each file in turn.
for n in "${names[@]}"; do
  d=$tmp/changed-$n
  mkrelease "$d"
  # Flip a bit of what is there: writing a fixed byte changes nothing when the random source
  # archive already holds it, one run in 256.
  old=$(od -An -tu1 -j1 -N1 "$d/$n")
  printf '%b' "\\0$(printf '%03o' $((old ^ 1)))" | dd of="$d/$n" bs=1 seek=1 count=1 conv=notrunc 2>/dev/null
  run "$d"
  check "a changed byte in $n: exits non-zero" "$([ "$rc" != 0 ] && echo true)" "exit $rc"
  check "a changed byte in $n: output names the file" "$(grep -q -- "$n" <<<"$out" && echo true)"
  check "a changed byte in $n: no 'checksums ok'" "$(! grep -qx 'checksums ok' <<<"$out" && echo true)"
  check "a changed byte in $n: the attestation step is not started" "$([ "$ghcalled" = false ] && echo true)"
done

# A missing file, in each file in turn.
for n in "${names[@]}"; do
  d=$tmp/missing-$n
  mkrelease "$d"
  rm "$d/$n"
  run "$d"
  check "missing $n: exits non-zero" "$([ "$rc" != 0 ] && echo true)" "exit $rc"
  check "missing $n: output names the file" "$(grep -q -- "$n" <<<"$out" && echo true)"
  check "missing $n: no 'checksums ok'" "$(! grep -qx 'checksums ok' <<<"$out" && echo true)"
  check "missing $n: the attestation step is not started" "$([ "$ghcalled" = false ] && echo true)"
done

# No SHA256SUMS at all is a failure too.
mkrelease "$tmp/nosums"
rm "$tmp/nosums/SHA256SUMS"
run "$tmp/nosums"
check "no SHA256SUMS: exits non-zero without 'checksums ok'" "$([ "$rc" != 0 ] && ! grep -qx 'checksums ok' <<<"$out" && echo true)"

exit "$fail"
