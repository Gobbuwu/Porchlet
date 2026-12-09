#!/usr/bin/env bash
# Locked test (ADR 0049) for issues #196 (AC1-AC4) and #198 (AC3), spec #195 US1, US2, US4, US9,
# D1, D2, D3, D9, ADR 0059 decisions 1 to 3, M6.md threats T2, T4, T5.
#
# Contract of scripts/release/build-release.sh <tag> <outdir>:
#  - It releases the git repository it is run in (run it from the repository root; the test does).
#  - It reads the ref `origin/main` of that repository to decide whether a tag is "on main". The test
#    creates a bare repository as `origin`, pushes `main` to it, and so `origin/main` exists locally;
#    a tag whose commit is not reachable from `origin/main` is refused. No network is used.
#  - Refusals exit non-zero, print the key on stdout or stderr, and leave no SHA256SUMS in <outdir>:
#      release-dirty-tree      a tracked file differs from HEAD
#      release-tag-invalid     tag is not vMAJOR.MINOR.PATCH or vMAJOR.MINOR.PATCH-rc.N
#      release-tag-not-on-main the tag's commit is not reachable from origin/main
#      release-env-file        (proposed spec addition, T4) the archive would hold a tracked file named
#                              `.env` or `.env.*` other than `.env.example`, at any depth
#  - Files for tag vX.Y.Z in <outdir>: porchlet-X.Y.Z-source.tar.gz, porchlet-X.Y.Z-sbom.cdx.json,
#    porchlet-X.Y.Z-build-inputs.json, porchlet-X.Y.Z-third-party-notices.txt, SHA256SUMS (more files
#    are allowed, for example a dependency archive under 500 MiB). The build-inputs file must contain
#    the tag's commit id, the SHA-256 of package-lock.json and the Node version as text.
#  - The fixture repository holds a small package.json and package-lock.json (offline: `npm sbom
#    --package-lock-only` reads only the lockfile), a copy of this checkout's scripts/ directory, and
#    a complete set of release documents (so the script may run scripts/release/check-docs.sh or
#    scripts/ci/licences/check.py inside it). It needs no network and no Supabase stack.
#  - The notices file is checked for each production component's name only; licence texts need
#    installed packages and are unverified here.
# Like the other gate self-tests it prints "FAIL <check>" per failing check and exits non-zero.
set -uo pipefail

root=$(git rev-parse --show-toplevel)
script=scripts/release/build-release.sh
fail=0
check() { # check <description> <true|false> [detail]
  if [ "$2" = true ]; then echo "ok   $1"; else echo "FAIL $1${3:+ ($3)}"; fail=1; fi
}

if [ ! -x "$root/$script" ]; then
  echo "FAIL $script exists and is executable"
  exit 1
fi

tmp=$(mktemp -d)
# shellcheck disable=SC2317,SC2329 # runs through the EXIT trap
cleanup() { rm -rf "$tmp"; }
trap cleanup EXIT

write_docs() { # write_docs <dir>: every file check-docs.sh requires, each with its required lines
  mkdir -p "$1/docs/legal"
  printf '# Security\n\nReport at https://github.com/example/porchlet/security/advisories/new\nWe acknowledge within 7 days.\n' >"$1/SECURITY.md"
  printf '# Changelog\n\n## [Unreleased]\n' >"$1/CHANGELOG.md"
  printf '# Setup\n' >"$1/docs/setup.md"
  printf '# Settings\n' >"$1/docs/settings.md"
  printf '# Privacy policy template\n\nAn invited email address stays in the operator'"'"'s records after the invitee deletes their account.\n' >"$1/docs/legal/privacy-policy-template.md"
  printf '# Data inventory\n' >"$1/docs/legal/data-inventory.md"
  printf '# Review packet\n' >"$1/docs/legal/review-packet.md"
}

mkfixture() { # mkfixture <name>: <tmp>/<name>/origin.git (bare) and <tmp>/<name>/work with main pushed
  local d=$tmp/$1
  mkdir -p "$d"
  git init -q --bare -b main "$d/origin.git"
  git init -q -b main "$d/work"
  (
    cd "$d/work" || exit 1
    git config user.name "Fixture"
    git config user.email "fixture@example.test"
    git config commit.gpgsign false
    git config tag.gpgsign false
    export GIT_AUTHOR_DATE="2030-01-01T00:00:00Z" GIT_COMMITTER_DATE="2030-01-01T00:00:00Z"
    cp -a "$root/scripts" scripts
    printf '.env*\n!.env.example\nnode_modules\n' >.gitignore
    printf 'SITE_URL=\n' >.env.example
    cat >package.json <<'JSON'
{"name":"porchlet-fixture","version":"1.2.3","private":true,"license":"MIT","dependencies":{"alpha":"^1.0.0","beta":"^2.0.0","@scope/gamma":"^3.0.0"},"devDependencies":{"delta":"^9.0.0"}}
JSON
    cat >package-lock.json <<'JSON'
{"name":"porchlet-fixture","version":"1.2.3","lockfileVersion":3,"requires":true,"packages":{
"":{"name":"porchlet-fixture","version":"1.2.3","license":"MIT","dependencies":{"alpha":"^1.0.0","beta":"^2.0.0","@scope/gamma":"^3.0.0"},"devDependencies":{"delta":"^9.0.0"}},
"node_modules/alpha":{"version":"1.0.0","resolved":"https://registry.npmjs.org/alpha/-/alpha-1.0.0.tgz","integrity":"sha512-AAAA","license":"MIT","dependencies":{"beta":"^0.5.0"}},
"node_modules/alpha/node_modules/beta":{"version":"0.5.0","resolved":"https://registry.npmjs.org/beta/-/beta-0.5.0.tgz","integrity":"sha512-EEEE","license":"MIT"},
"node_modules/beta":{"version":"2.1.3","resolved":"https://registry.npmjs.org/beta/-/beta-2.1.3.tgz","integrity":"sha512-BBBB","license":"ISC"},
"node_modules/@scope/gamma":{"version":"3.0.0","resolved":"https://registry.npmjs.org/@scope/gamma/-/gamma-3.0.0.tgz","integrity":"sha512-CCCC","license":"Apache-2.0"},
"node_modules/delta":{"version":"9.9.9","resolved":"https://registry.npmjs.org/delta/-/delta-9.9.9.tgz","integrity":"sha512-DDDD","dev":true,"license":"MIT"}
}}
JSON
    mkdir -p supabase/migrations
    printf 'create table public.t (id int);\n' >supabase/migrations/20300101000000_first.sql
    write_docs .
    git add -A
    git commit -q -m "fixture"
    git remote add origin "$d/origin.git"
    git -c push.negotiate=false push -q origin main
  ) || echo "fixture $1 failed" >&2
}

# build <name> <tag> <outdir>: runs the script in the fixture; sets $out (output) and $rc.
build() {
  out=$(cd "$tmp/$1/work" && "./$script" "$2" "$3" 2>&1) && rc=0 || rc=$?
}

refused() { # refused <description> <key> <fixture> <tag>
  local o="$tmp/out-refused-$RANDOM"
  build "$3" "$4" "$o"
  check "$1: exits non-zero" "$([ "$rc" != 0 ] && echo true)" "exit $rc"
  check "$1: prints $2" "$(grep -q -- "$2" <<<"$out" && echo true)" "$(tail -3 <<<"$out" | tr '\n' ' ')"
  check "$1: writes no SHA256SUMS" "$([ ! -e "$o/SHA256SUMS" ] && echo true)"
}

# ---- a good build -----------------------------------------------------------------------------
mkfixture good
(cd "$tmp/good/work" && git tag -a v1.2.3 -m v1.2.3 && git tag -a v1.2.3-rc.1 -m rc)
out1=$tmp/out1 out2=$tmp/out2
build good v1.2.3 "$out1"
check "a tag on main builds (exit 0)" "$([ "$rc" = 0 ] && echo true)" "exit $rc: $(tail -3 <<<"$out" | tr '\n' ' ')"
for f in porchlet-1.2.3-source.tar.gz porchlet-1.2.3-sbom.cdx.json porchlet-1.2.3-build-inputs.json \
         porchlet-1.2.3-third-party-notices.txt SHA256SUMS; do
  check "file $f exists" "$([ -s "$out1/$f" ] && echo true)"
done
check "sha256sum -c SHA256SUMS passes" "$( (cd "$out1" && sha256sum -c SHA256SUMS >/dev/null 2>&1) && echo true)"
sums_ok=true
for f in porchlet-1.2.3-source.tar.gz porchlet-1.2.3-sbom.cdx.json porchlet-1.2.3-build-inputs.json porchlet-1.2.3-third-party-notices.txt; do
  grep -q "  $f\$" "$out1/SHA256SUMS" 2>/dev/null || sums_ok=false
done
check "SHA256SUMS lists the four other files" "$sums_ok"

sleep 1 # a second apart: a timestamp in any file would show
build good v1.2.3 "$out2"
check "a second run builds (exit 0)" "$([ "$rc" = 0 ] && echo true)" "exit $rc"
same=true
[ "$(cd "$out1" && printf "%s\n" * | sort)" = "$(cd "$out2" 2>/dev/null && printf "%s\n" * | sort)" ] || same=false
for f in "$out1"/*; do cmp -s "$f" "$out2/$(basename "$f")" || same=false; done
check "two runs on one tag give the same files, byte for byte" "$same"

src="$out1/porchlet-1.2.3-source.tar.gz"
listing=$(tar -tzf "$src" 2>/dev/null)
check "source archive has everything under porchlet-1.2.3/ and holds package.json" \
  "$(grep -qx 'porchlet-1.2.3/package.json' <<<"$listing" && ! grep -qv '^porchlet-1.2.3/' <<<"$listing" && echo true)"
check "source archive is gzip -n (no file name or time in the header)" \
  "$([ "$(head -c 10 "$src" 2>/dev/null | od -An -tx1 -j3 -N1 | tr -d ' ')" = 00 ] && echo true)"

commit=$(cd "$tmp/good/work" && git rev-parse 'v1.2.3^{commit}')
locksha=$(sha256sum "$tmp/good/work/package-lock.json" | cut -d' ' -f1)
bi="$out1/porchlet-1.2.3-build-inputs.json"
check "build-inputs.json is JSON" "$(python3 -I -c 'import json,sys; json.load(open(sys.argv[1]))' "$bi" 2>/dev/null && echo true)"
check "build-inputs.json has the commit id" "$(grep -q "$commit" "$bi" 2>/dev/null && echo true)"
check "build-inputs.json has the package-lock.json SHA-256" "$(grep -q "$locksha" "$bi" 2>/dev/null && echo true)"
check "build-inputs.json has the Node version" "$(grep -q "$(node -v | tr -d v)" "$bi" 2>/dev/null && echo true)"
check "build-inputs.json names the tag and a migration" "$(grep -q 'v1.2.3' "$bi" 2>/dev/null && grep -q '20300101000000' "$bi" 2>/dev/null && echo true)"

# SBOM: CycloneDX 1.5; every non-dev lockfile package at its locked version; no dev package.
python3 -I - "$tmp/good/work/package-lock.json" "$out1/porchlet-1.2.3-sbom.cdx.json" <<'PY' && sbom=true || sbom=false
import json, sys
lock = json.load(open(sys.argv[1]))
bom = json.load(open(sys.argv[2]))
assert bom.get("bomFormat") == "CycloneDX", "bomFormat"
assert bom.get("specVersion") == "1.5", "specVersion"
have = {((c.get("group") + "/") if c.get("group") else "") + c["name"] + "@" + c["version"] for c in bom.get("components", [])}
prod, dev = set(), set()
for path, pkg in lock["packages"].items():
    if path == "":
        continue
    name = pkg.get("name") or path.split("node_modules/")[-1]
    (dev if pkg.get("dev") else prod).add(name + "@" + pkg["version"])
assert prod <= have, "missing from the SBOM: %s" % sorted(prod - have)
assert not (dev & have), "dev package in the SBOM: %s" % sorted(dev & have)
PY
check "SBOM is CycloneDX 1.5 and lists every production lockfile package at its version, no dev package" "$sbom"

notices="$out1/porchlet-1.2.3-third-party-notices.txt"
nok=true
for n in alpha beta @scope/gamma; do grep -q -- "$n" "$notices" 2>/dev/null || nok=false; done
check "notices name every production component (alpha, beta, @scope/gamma)" "$nok"
check "notices leave out the dev-only package" "$(! grep -q 'delta' "$notices" 2>/dev/null && [ -s "$notices" ] && echo true)"

out3=$tmp/out3
build good v1.2.3-rc.1 "$out3"
check "an -rc.N tag builds files named porchlet-1.2.3-rc.1-*" \
  "$([ "$rc" = 0 ] && [ -s "$out3/porchlet-1.2.3-rc.1-source.tar.gz" ] && [ -s "$out3/porchlet-1.2.3-rc.1-sbom.cdx.json" ] && [ -s "$out3/SHA256SUMS" ] && echo true)" "exit $rc"

# ---- refusals ---------------------------------------------------------------------------------
# Wrong shapes; each tag exists on the same commit so only its name can be the reason.
(cd "$tmp/good/work" && git tag v1.2 && git tag 1.2.3 && git tag v1.2.3-beta && git tag v1.2.3-rc.x)
refused "tag v1.2" release-tag-invalid good v1.2
refused "tag 1.2.3 (no v)" release-tag-invalid good 1.2.3
refused "tag v1.2.3-beta" release-tag-invalid good v1.2.3-beta
refused "tag v1.2.3-rc.x" release-tag-invalid good v1.2.3-rc.x

# A dirty tree: a tracked file changed after the tag.
(cd "$tmp/good/work" && echo ' ' >>package.json)
refused "a tracked file changed" release-dirty-tree good v1.2.3
(cd "$tmp/good/work" && git checkout -q package.json)
build good v1.2.3 "$tmp/out4"
check "the same tree is accepted again once clean" "$([ "$rc" = 0 ] && echo true)" "exit $rc"

# A tag on a commit that is not on origin/main.
mkfixture off
(cd "$tmp/off/work" && git checkout -q -b feature && echo x >extra.txt && git add extra.txt \
  && GIT_COMMITTER_DATE="2030-01-02T00:00:00Z" git commit -q -m "off main" && git tag -a v2.0.0 -m v2.0.0)
refused "a tag on a commit that is not on origin/main" release-tag-not-on-main off v2.0.0

# A tracked .env file would ship in the archive (git add -f, since .gitignore hides it).
mkfixture envfile
(cd "$tmp/envfile/work" && echo 'SUPABASE_SECRET_KEY=leak' >.env && git add -f .env && git commit -q -m "oops" \
  && git -c push.negotiate=false push -q origin main && git tag -a v1.3.0 -m v1.3.0)
refused "a tracked .env file" release-env-file envfile v1.3.0
(cd "$tmp/envfile/work" && git rm -q -f .env && mkdir -p config && echo 'X=1' >config/.env.production \
  && git add -f config/.env.production && git commit -q -m "oops 2" && git -c push.negotiate=false push -q origin main && git tag -a v1.3.1 -m v1.3.1)
refused "a tracked config/.env.production file" release-env-file envfile v1.3.1
(cd "$tmp/envfile/work" && git rm -q -f config/.env.production && git commit -q -m "clean" && git -c push.negotiate=false push -q origin main && git tag -a v1.3.2 -m v1.3.2)
build envfile v1.3.2 "$tmp/out5"
check "only .env.example tracked: the build is accepted" "$([ "$rc" = 0 ] && echo true)" "exit $rc: $(tail -2 <<<"$out" | tr '\n' ' ')"

exit "$fail"
