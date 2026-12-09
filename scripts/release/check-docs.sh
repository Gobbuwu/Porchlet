#!/usr/bin/env bash
# Release documents check (ADR 0060 decision 7, spec #195 D6, issue #200).
# Usage: scripts/release/check-docs.sh [root]   (root defaults to the repository root)
#
# Fails (exit 1) when a release document is missing, or SECURITY.md lacks the private-reporting
# link (`security/advisories/new`) or the `7 days` line, or the privacy policy template lacks a
# line saying an invited email stays (or remains) after the invitee deletes their account.
# Prints "FAIL <what>" for each problem and the path of each missing file.
set -uo pipefail

root=${1:-$(git rev-parse --show-toplevel)}
fail=0
problem() { echo "FAIL $1"; fail=1; }

files=(
  SECURITY.md
  CHANGELOG.md
  docs/setup.md
  docs/settings.md
  docs/legal/privacy-policy-template.md
  docs/legal/data-inventory.md
  docs/legal/review-packet.md
)
for f in "${files[@]}"; do
  [ -f "$root/$f" ] || problem "missing file $f"
done

if [ -f "$root/SECURITY.md" ]; then
  grep -q 'security/advisories/new' "$root/SECURITY.md" || problem "SECURITY.md has no private-reporting link (security/advisories/new)"
  grep -q '7 days' "$root/SECURITY.md" || problem "SECURITY.md does not say '7 days'"
fi

privacy=docs/legal/privacy-policy-template.md
if [ -f "$root/$privacy" ]; then
  # One line must hold both the words; -i makes the match case-insensitive. One grep, no pipe:
  # under pipefail an early-exiting `grep -q` could SIGPIPE the first grep and fail a good file.
  grep -Eiq 'invited email.*(stays|remains)|(stays|remains).*invited email' "$root/$privacy" ||
    problem "$privacy has no line with 'invited email' and 'stays' or 'remains'"
fi

if [ "$fail" = 0 ]; then echo "release documents ok"; fi
exit "$fail"
