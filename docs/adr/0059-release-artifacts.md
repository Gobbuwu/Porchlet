# 0059. Release artifacts: one build script, CycloneDX SBOM, checksums, GitHub attestations

- Status: Accepted (2026-12-09, M6 spec #195 D1 to D5, D9, D18; self-reviewed under full autonomy).

## Context

Definition of done item 8 asks each release for an SBOM, checksums, a signature or build attestation, and archived build inputs; the constitution names NIST SSDF (PS.2, PS.3: protect and archive releases, provide integrity checks). Porchlet ships as source that operators deploy to their own host, so the release is the source plus the facts needed to check and rebuild it. Budget is $0.

## Decision

1. **One script** `scripts/release/build-release.sh <tag> <outdir>` builds every file, in CI and on a maintainer's machine. It refuses a dirty tree (`release-dirty-tree`), a tag not shaped `vMAJOR.MINOR.PATCH` or `vMAJOR.MINOR.PATCH-rc.N` (`release-tag-invalid`), and a tag whose commit is not on `origin/main` (`release-tag-not-on-main`). Same tag, same bytes.
2. **Files** for `vX.Y.Z`: `porchlet-X.Y.Z-source.tar.gz` (`git archive --prefix=porchlet-X.Y.Z/`, `gzip -n`), `porchlet-X.Y.Z-sbom.cdx.json`, `porchlet-X.Y.Z-build-inputs.json`, `porchlet-X.Y.Z-third-party-notices.txt`, `SHA256SUMS`. The lockfile's `integrity` hashes pin every dependency; a copy of the dependency tarballs is added only if it is under 500 MiB (measured by #196).
3. **SBOM**: CycloneDX 1.5 JSON from npm's built-in `npm sbom --sbom-format cyclonedx --sbom-type application --omit dev --package-lock-only` (docs.npmjs.com/cli/v10/commands/npm-sbom). No new dependency. SPDX is not shipped: one format is enough for item 8, and CycloneDX is what OSV-Scanner (already in CI) reads.
4. **Attestations, not maintainer keys**: `.github/workflows/release.yml` (tag `v*`) runs the script and calls `actions/attest` (v4.2.2, pinned by SHA) once for SLSA build provenance on every file and once with `sbom-path` binding the SBOM to the source archive. `actions/attest-build-provenance` and `actions/attest-sbom` are now wrappers over `actions/attest` and the latter is being deprecated (their READMEs, read 2026-12-09), so the workflow uses `actions/attest` directly. Permissions `id-token: write`, `attestations: write`, `artifact-metadata: write` (actions/attest README) and `contents: write` for the release, only in the job that needs them. Free on public repositories (docs.github.com, "Using artifact attestations to establish provenance for builds"). No long-lived key exists to leak or rotate.
5. **Verification** for operators: `scripts/release/verify-release.sh <dir>` runs `sha256sum -c SHA256SUMS` and `gh attestation verify <file> --repo Gobbuwu/porchlet` for each file.
6. **Licences**: `scripts/ci/licences/check.py` reads the SBOM and fails on a production licence outside an allowlist (MIT, ISC, BSD-2-Clause, BSD-3-Clause, Apache-2.0, 0BSD, BlueOak-1.0.0) unless `scripts/ci/licences/exceptions.txt` names the package with a reason. The notices file is built from the SBOM and each package's licence text.
7. **Versions**: `package.json` carries the release version; `CHANGELOG.md` (Keep a Changelog); major 0 releases are GitHub pre-releases; `-rc.N` tags test the workflow.

## Consequences

Trust rests on GitHub's OIDC and Sigstore's public-good instance (attestations of a public repo are written to Sigstore's public transparency log, which cannot be deleted). Anyone can check a file without a key from us. A release can come only from a pushed tag whose commit is on `main`, which the `main` ruleset already guards (PRs, required checks). Measured 2026-12-09 on `main` 75ac5fd: 66 production components; 14 carry LGPL-3.0-or-later (sharp's libvips binaries), so they need an exception and a lawyer's look (ADR 0060).

## Alternatives

- GPG or minisign signatures by Gobbu: a key to keep safe and rotate, and a step only Gobbu can do. Rejected for 0.x; attestations meet item 8 ("signature or build attestation").
- `@cyclonedx/cyclonedx-npm`: a new dependency for what npm already does.
- Docker image releases: out of scope (operators deploy source to Vercel).
