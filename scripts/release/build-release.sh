#!/usr/bin/env bash
# Builds the release files for a tag (spec #195 D1 to D3, ADR 0059). One script, run by the release
# workflow and by a maintainer; the same tag gives the same bytes.
#
# Usage: scripts/release/build-release.sh <tag> <outdir>      (from the root of the git repository)
#   tag     vMAJOR.MINOR.PATCH or vMAJOR.MINOR.PATCH-rc.N, an existing tag whose commit is on origin/main
#   outdir  receives porchlet-X.Y.Z-source.tar.gz, -sbom.cdx.json, -build-inputs.json,
#           -third-party-notices.txt and SHA256SUMS
# Environment:
#   RELEASE_LICENCE_TEXTS  none (default) | fetch: where the notices get licence texts
#                          (scripts/release/make-notices.py --texts). The release workflow sets `fetch`.
#                          (The installed-packages mode of make-notices.py is not offered here: the
#                          working tree's node_modules may not match the tag's lockfile.)
# origin/main must be current and complete (the workflow checks out with fetch-depth 0): the script
# reads it and does not fetch.
# Refusals (exit 1, the key on stderr, nothing written to outdir):
#   release-not-a-repo   release-tag-invalid  release-dirty-tree  release-tag-missing  release-tag-not-on-main
#   release-env-file     release-licence-check  release-licence-texts
set -euo pipefail
export LC_ALL=C TZ=UTC

die() { echo "$1: $2" >&2; exit 1; }

[ "$#" -eq 2 ] || { echo "usage: $0 <tag> <outdir>" >&2; exit 2; }
tag=$1
outdir=$(realpath -m "$2") # absolute, before the cd to the repository root below
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)

# 1. The tag's shape. Numbers have no leading zeros (semver 2.0.0).
num='(0|[1-9][0-9]*)'
[[ "$tag" =~ ^v${num}\.${num}\.${num}(-rc\.${num})?$ ]] \
  || die release-tag-invalid "'$tag' is not vMAJOR.MINOR.PATCH or vMAJOR.MINOR.PATCH-rc.N"
version=${tag#v}
name=porchlet-$version

git rev-parse --show-toplevel >/dev/null 2>&1 || die release-not-a-repo "not inside a git repository"
cd "$(git rev-parse --show-toplevel)"

# 2. A clean tree: no tracked file differs from HEAD (untracked files are not in the archive).
[ -z "$(git status --porcelain --untracked-files=no)" ] \
  || die release-dirty-tree "a tracked file differs from HEAD: $(git status --porcelain --untracked-files=no | head -3 | tr '\n' ';')"

# 3. The tag exists and its commit is on origin/main. Everything below reads that commit, not the
# working tree.
commit=$(git rev-parse --verify --quiet "refs/tags/$tag^{commit}") || die release-tag-missing "no tag $tag"
git rev-parse --verify --quiet origin/main >/dev/null || die release-tag-not-on-main "no origin/main to compare with (git fetch origin main)"
git merge-base --is-ancestor "$commit" origin/main \
  || die release-tag-not-on-main "$tag ($commit) is not reachable from origin/main"

# 4. No .env file in the archive (T4): `.env` or `.env.*` other than `.env.example`, at any depth.
envfiles=$(git ls-tree -r --name-only "$commit" | awk -F/ '$NF == ".env" || ($NF ~ /^\.env\./ && $NF != ".env.example")')
[ -z "$envfiles" ] || die release-env-file "tracked env file(s) in $tag: $(tr '\n' ' ' <<<"$envfiles")"

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
stage=$work/out
src=$work/src
mkdir -p "$stage" "$src"

# 5. Source archive: the tag's tracked files; git writes the commit time into every entry.
git archive --format=tar --prefix="$name/" "$commit" | gzip -n >"$stage/$name-source.tar.gz"

# Everything else is built from the archive's contents, so it describes exactly what is shipped.
tar -xzf "$stage/$name-source.tar.gz" -C "$src" --strip-components=1
commit_epoch=$(git show -s --format=%ct "$commit")

pkg_version=$(python3 -I -c 'import json,sys; print(json.load(open(sys.argv[1]))["version"])' "$src/package.json")
[ "$pkg_version" = "${version%%-rc.*}" ] \
  || echo "warning: package.json version $pkg_version differs from tag $tag; the release workflow refuses this" >&2

# 6. SBOM: npm's CycloneDX output for the production lockfile packages. Three fields vary between
# runs or machines, so they are fixed: serialNumber (random), metadata.timestamp (now), and
# metadata.component.name (npm takes the directory's name). See ADR 0059 "As built".
(cd "$src" && npm sbom --sbom-format cyclonedx --sbom-type application --omit dev --package-lock-only >"$work/sbom.raw.json")
python3 -I - "$work/sbom.raw.json" "$stage/$name-sbom.cdx.json" "$commit" "$commit_epoch" "$src/package.json" <<'PY'
import datetime, json, sys, uuid
raw, out, commit, epoch, pkg = sys.argv[1:6]
bom = json.load(open(raw))
bom["serialNumber"] = "urn:uuid:" + str(uuid.uuid5(uuid.NAMESPACE_URL, "https://github.com/Gobbuwu/porchlet/sbom/" + commit))
bom["metadata"]["timestamp"] = datetime.datetime.fromtimestamp(int(epoch), datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
bom["metadata"]["component"]["name"] = json.load(open(pkg))["name"]
with open(out, "w", encoding="utf-8", newline="\n") as f:
    json.dump(bom, f, indent=2, ensure_ascii=False)
    f.write("\n")
PY

# 7. Licence check on the production components (ADR 0059 decision 6).
python3 -I "$src/scripts/ci/licences/check.py" --sbom "$stage/$name-sbom.cdx.json" --exceptions "$src/scripts/ci/licences/exceptions.txt" >&2 \
  || die release-licence-check "a production dependency's licence is not allowed (see above)"

# 8. Third-party notices from the SBOM and the packages' licence files.
texts=${RELEASE_LICENCE_TEXTS:-none}
case "$texts" in none | fetch) ;; *) die release-licence-texts "RELEASE_LICENCE_TEXTS must be none or fetch, not '$texts'" ;; esac
python3 -I "$here/make-notices.py" --sbom "$stage/$name-sbom.cdx.json" --out "$stage/$name-third-party-notices.txt" --texts "$texts"

# 9. Build inputs: what is needed to rebuild and compare.
python3 -I - "$stage/$name-build-inputs.json" "$tag" "$commit" "$commit_epoch" "$src" "$texts" "$(node -v)" "$(npm -v)" <<'PY'
import datetime, hashlib, json, os, sys
out, tag, commit, epoch, src, texts, node, npm = sys.argv[1:9]
lock = hashlib.sha256(open(os.path.join(src, "package-lock.json"), "rb").read()).hexdigest()
mig = os.path.join(src, "supabase", "migrations")
inputs = {
    "tag": tag,
    "commit": commit,
    "commitTime": datetime.datetime.fromtimestamp(int(epoch), datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
    "packageLockSha256": lock,
    "node": node.lstrip("v"),
    "npm": npm,
    "licenceTexts": texts,
    "migrations": sorted(os.listdir(mig)) if os.path.isdir(mig) else [],
}
with open(out, "w", encoding="utf-8", newline="\n") as f:
    json.dump(inputs, f, indent=2)
    f.write("\n")
PY

# 10. Checksums last, then publish the set to outdir.
(cd "$stage" && sha256sum "$name-source.tar.gz" "$name-sbom.cdx.json" "$name-build-inputs.json" "$name-third-party-notices.txt" >SHA256SUMS)
mkdir -p "$outdir"
rm -f "$outdir/SHA256SUMS"
cp "$stage/$name-source.tar.gz" "$stage/$name-sbom.cdx.json" "$stage/$name-build-inputs.json" "$stage/$name-third-party-notices.txt" "$outdir/"
cp "$stage/SHA256SUMS" "$outdir/SHA256SUMS"
echo "built $name in $outdir"
