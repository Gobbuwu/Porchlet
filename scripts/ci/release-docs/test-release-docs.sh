#!/usr/bin/env bash
# Locked test (ADR 0049) for issue #200 AC1 and issue #202 AC2, spec #195 US5, US8, D6, D10,
# ADR 0060 decision 7, threats T6, T8.
#
# Contract of scripts/release/check-docs.sh <root> (<root> is a repository root):
#  - Exit 0 when all of these files exist under <root>: SECURITY.md, CHANGELOG.md, docs/setup.md,
#    docs/settings.md, docs/legal/privacy-policy-template.md, docs/legal/data-inventory.md,
#    docs/legal/review-packet.md, and the line checks below pass.
#  - Otherwise non-zero, and the output names each missing file by its path under <root>, or, for a
#    line check, the file that fails it.
#  - SECURITY.md must contain a link whose URL contains `security/advisories/new`, and the text
#    `7 days`.
#  - The privacy template must contain one line with both "invited email" and either "stays" or
#    "remains", matched case-insensitively. The fixed marker sentence used here is:
#    "An invited email address stays in the operator's records after the invitee deletes their
#    account." The words on different lines do not count.
# It prints "FAIL <check>" per failing check and exits non-zero.
set -uo pipefail

root=$(git rev-parse --show-toplevel)
script=$root/scripts/release/check-docs.sh
fail=0
check() { # check <description> <true|false> [detail]
  if [ "$2" = true ]; then echo "ok   $1"; else echo "FAIL $1${3:+ ($3)}"; fail=1; fi
}

if [ ! -x "$script" ]; then
  echo "FAIL scripts/release/check-docs.sh exists and is executable"
  exit 1
fi

tmp=$(mktemp -d)
# shellcheck disable=SC2317,SC2329 # runs through the EXIT trap
cleanup() { rm -rf "$tmp"; }
trap cleanup EXIT

SEC_OK=$'# Security\n\nReport privately: https://github.com/example/porchlet/security/advisories/new\nWe acknowledge and triage within 7 days.\n'
PRIV_OK=$'# Privacy policy template\n\nAn invited email address stays in the operator'"'"'s records after the invitee deletes their account.\n'

mkdocs() { # mkdocs <dir> [security text] [privacy text]: a complete, passing tree
  mkdir -p "$1/docs/legal"
  printf '%s' "${2-$SEC_OK}" >"$1/SECURITY.md"
  printf '# Changelog\n' >"$1/CHANGELOG.md"
  printf '# Setup\n' >"$1/docs/setup.md"
  printf '# Settings\n' >"$1/docs/settings.md"
  printf '%s' "${3-$PRIV_OK}" >"$1/docs/legal/privacy-policy-template.md"
  printf '# Data inventory\n' >"$1/docs/legal/data-inventory.md"
  printf '# Review packet\n' >"$1/docs/legal/review-packet.md"
}
run() { out=$("$script" "$1" 2>&1) && rc=0 || rc=$?; }
fails_naming() { # fails_naming <description> <dir> <text the output must contain>
  run "$2"
  check "$1: exits non-zero" "$([ "$rc" != 0 ] && echo true)" "exit $rc"
  check "$1: output names $3" "$(grep -q -- "$3" <<<"$out" && echo true)" "$(tail -3 <<<"$out" | tr '\n' ' ')"
}

mkdocs "$tmp/ok"
run "$tmp/ok"
check "a complete tree passes" "$([ "$rc" = 0 ] && echo true)" "exit $rc: $(tail -3 <<<"$out" | tr '\n' ' ')"

for f in SECURITY.md CHANGELOG.md docs/setup.md docs/settings.md docs/legal/privacy-policy-template.md \
         docs/legal/data-inventory.md docs/legal/review-packet.md; do
  d=$tmp/missing-$(tr / _ <<<"$f")
  mkdocs "$d"
  rm -f "${d:?}/${f:?}"
  fails_naming "missing $f" "$d" "$f"
done

mkdocs "$tmp/nolink" $'# Security\n\nReport it at https://github.com/example/porchlet/security\nWe acknowledge within 7 days.\n'
fails_naming "SECURITY.md without a security/advisories/new link" "$tmp/nolink" "SECURITY.md"

mkdocs "$tmp/nodays" $'# Security\n\nReport at https://github.com/example/porchlet/security/advisories/new\nWe reply within a week.\n'
fails_naming "SECURITY.md without '7 days'" "$tmp/nodays" "SECURITY.md"

mkdocs "$tmp/noinvite" "$SEC_OK" $'# Privacy policy template\n\nWe store account emails.\n'
fails_naming "privacy template without the invited-email statement" "$tmp/noinvite" "privacy-policy-template.md"

mkdocs "$tmp/splitlines" "$SEC_OK" $'# Privacy policy template\n\nThe invited email is kept for the invitation.\nYour profile stays until you delete it.\n'
fails_naming "invited email and stays on different lines" "$tmp/splitlines" "privacy-policy-template.md"

mkdocs "$tmp/remains" "$SEC_OK" $'# Privacy policy template\n\nThe Invited Email REMAINS stored after you delete your account.\n'
run "$tmp/remains"
check "'Invited Email ... REMAINS' matches, case-insensitively" "$([ "$rc" = 0 ] && echo true)" "exit $rc: $(tail -2 <<<"$out" | tr '\n' ' ')"

exit "$fail"
