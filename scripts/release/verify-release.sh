#!/usr/bin/env bash
# Checks a downloaded release (spec #195 US3, D5, ADR 0059 decision 5).
#
# Usage: scripts/release/verify-release.sh <dir>
#   <dir> holds the release files and SHA256SUMS. Needs sha256sum and, for the second step, the
#   GitHub CLI (`gh`), signed in (`gh auth login`) or with GH_TOKEN set.
# Step 1: `sha256sum -c SHA256SUMS` in <dir>. Any changed or missing file stops the run, names the
#         file, and prints no "checksums ok". The attestation step does not start.
# Step 2: prints "checksums ok", then `gh attestation verify <file> --repo Gobbuwu/Porchlet` for every
#         file in SHA256SUMS and for SHA256SUMS itself; each must have a build provenance attestation
#         from this repository's release workflow (`--signer-workflow`, added to the spec's command so a
#         branch workflow cannot sign a release). Exit 0 only when every file passes; each failure names the file.
set -uo pipefail

repo=Gobbuwu/Porchlet
# Only attestations made by this repository's release workflow count, not any workflow of the repo.
signer=Gobbuwu/Porchlet/.github/workflows/release.yml

if [ "$#" -ne 1 ] || [ ! -d "$1" ]; then echo "usage: $0 <release dir>" >&2; exit 2; fi
cd "$1" || exit 2

command -v sha256sum >/dev/null 2>&1 || { echo "FAILED: sha256sum is needed (coreutils)" >&2; exit 1; }

if [ ! -f SHA256SUMS ]; then
  echo "FAILED: SHA256SUMS is missing from $1" >&2
  exit 1
fi

if ! sums=$(sha256sum -c --strict SHA256SUMS 2>&1); then
  echo "$sums" >&2
  echo "FAILED: checksums do not match (see the files named above); attestations not checked" >&2
  exit 1
fi
if [ -z "$sums" ]; then
  echo "FAILED: SHA256SUMS lists no files" >&2
  exit 1
fi
echo "checksums ok"

command -v gh >/dev/null 2>&1 || { echo "FAILED: the GitHub CLI (gh) is needed for the attestation step" >&2; exit 1; }

# File names come from SHA256SUMS: keep to plain names so none can be read as an option or a path.
files=()
while IFS= read -r line; do files+=("$line"); done < <(sed -E 's/^[0-9a-fA-F]+ [ *]//' SHA256SUMS)
[ "${#files[@]}" -gt 0 ] || { echo "FAILED: no file names read from SHA256SUMS" >&2; exit 1; }
files+=(SHA256SUMS)
failed=0
for f in "${files[@]}"; do
  if [[ ! "$f" =~ ^[A-Za-z0-9][A-Za-z0-9._-]*$ ]]; then
    echo "FAILED: refusing the file name '$f' in SHA256SUMS" >&2
    failed=1
    continue
  fi
  if gh attestation verify "$f" --repo "$repo" --signer-workflow "$signer"; then
    echo "attestation ok: $f"
  else
    echo "FAILED: attestation of $f" >&2
    failed=1
  fi
done
[ "$failed" -eq 0 ] || exit 1
echo "all attestations ok"
