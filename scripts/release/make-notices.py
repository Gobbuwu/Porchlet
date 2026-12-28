#!/usr/bin/env python3
"""Third-party notices for a release (spec #195 US9, D9, ADR 0059 decision 6).

Usage: python3 -I scripts/release/make-notices.py --sbom <cyclonedx.json> --out <file>
         [--texts none|node-modules|fetch] [--node-modules DIR]

Writes one block per production component of the SBOM (sorted by name, then version): name, version,
licence id or expression, then the text of the package's LICENSE, LICENCE, COPYING and NOTICE files,
or "licence text not found in package". The output holds no date and no path, so the same SBOM and
the same texts give the same bytes.

Where the texts come from (--texts):
  none          no texts (the default; offline, needs nothing). Every block says "not found".
  node-modules  read DIR/<name>/ for each component (DIR defaults to ./node_modules). npm installs only
                the packages of the machine's platform, so this misses the other platforms' optional
                packages.
  fetch         download each component's tarball from the SBOM's distribution URL, check its SHA-512
                against the SBOM hash (which npm copies from the lockfile's `integrity`), read the files
                from it. Complete for every platform and fixed by the lockfile, but needs the network.
A package that ships no licence file gets "licence text not found in package" (measured 2026-12-09 with
`fetch`: 20 of 66, among them the libvips and Next.js SWC binaries) and its npm page; the count goes to
stderr. For a GPL-family licence that is not enough (#257): the full text is kept in licence-texts/ and
appended once, and a GPL-family licence without a stored text exits non-zero.
A failed download or a hash mismatch exits non-zero.
"""
import argparse
import base64
import hashlib
import io
import json
import os
import re
import sys
import tarfile
import http.client
import ssl
import urllib.parse

NOT_FOUND = "licence text not found in package"
TEXT_FILE = re.compile(r"^(licen[sc]e|copying|notice)([-._].*)?$", re.IGNORECASE)
STORED_TEXTS = os.path.join(os.path.dirname(os.path.abspath(__file__)), "licence-texts")
GPL_FAMILY = re.compile(r"[A-Za-z0-9.+-]*GPL[A-Za-z0-9.+-]*", re.IGNORECASE)
MAX_TEXT = 200_000  # a licence file larger than this is not a licence text; keep the notices readable


def licence_label(component):
    parts = []
    for entry in component.get("licenses") or []:
        if "expression" in entry:
            parts.append(str(entry["expression"]))
        elif isinstance(entry.get("license"), dict):
            lic = entry["license"]
            parts.append(lic.get("id") or lic.get("name") or "unknown")
    return " AND ".join(parts) or "no licence stated"


def texts_from_dir(pkg_dir):
    found = []
    if not os.path.isdir(pkg_dir):
        return found
    for fn in sorted(os.listdir(pkg_dir)):
        p = os.path.join(pkg_dir, fn)
        if TEXT_FILE.match(fn) and os.path.isfile(p) and os.path.getsize(p) <= MAX_TEXT:
            with open(p, encoding="utf-8", errors="replace") as f:
                found.append((fn, f.read()))
    return found


REGISTRY_HOST = "registry.npmjs.org"


def texts_from_tarball(component):
    url = next((r["url"] for r in component.get("externalReferences", []) if r.get("type") == "distribution"), None)
    sha512 = next((h["content"] for h in component.get("hashes", []) if h.get("alg") == "SHA-512"), None)
    if not url or not sha512:
        raise SystemExit("make-notices: %s has no distribution URL or SHA-512 in the SBOM" % component["name"])
    parsed = urllib.parse.urlsplit(url)
    if parsed.scheme != "https" or parsed.hostname != REGISTRY_HOST or parsed.port not in (None, 443):
        raise SystemExit("make-notices: refusing a tarball URL outside https://%s: %s" % (REGISTRY_HOST, url))
    proxy = urllib.parse.urlsplit(os.environ.get("HTTPS_PROXY") or os.environ.get("https_proxy") or "")
    if proxy.hostname:  # CONNECT tunnel; TLS still verified against the registry host
        conn = http.client.HTTPSConnection(  # nosemgrep: python.lang.security.audit.httpsconnection-detected.httpsconnection-detected
            proxy.hostname, proxy.port or 3128, timeout=60, context=ssl.create_default_context())  # certs verified (ADR 0012 triage)
        conn.set_tunnel(REGISTRY_HOST, 443)
    else:
        conn = http.client.HTTPSConnection(  # nosemgrep: python.lang.security.audit.httpsconnection-detected.httpsconnection-detected
            REGISTRY_HOST, timeout=60, context=ssl.create_default_context())  # certs verified (ADR 0012 triage)
    try:
        conn.request("GET", parsed.path)
        r = conn.getresponse()
        if r.status != 200:
            raise SystemExit("make-notices: HTTP %d for %s" % (r.status, url))
        data = r.read()
    finally:
        conn.close()
    if hashlib.sha512(data).hexdigest() != sha512.lower():
        raise SystemExit("make-notices: tarball hash mismatch for %s (%s)" % (component["name"], url))
    found = []
    with tarfile.open(fileobj=io.BytesIO(data), mode="r:gz") as tar:
        for m in tar.getmembers():
            parts = m.name.split("/")  # npm tarballs hold everything under package/
            if m.isfile() and len(parts) == 2 and TEXT_FILE.match(parts[1]) and m.size <= MAX_TEXT:
                found.append((parts[1], tar.extractfile(m).read().decode("utf-8", errors="replace")))
    return sorted(found)


def main(argv):
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--sbom", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--texts", choices=("none", "node-modules", "fetch"), default="none")
    ap.add_argument("--node-modules", default="node_modules")
    args = ap.parse_args(argv)

    with open(args.sbom, encoding="utf-8") as f:
        components = json.load(f).get("components", [])
    components.sort(key=lambda c: (c.get("name", ""), c.get("version", "")))

    missing = []
    blocks = []
    stored = {}
    for c in components:
        if args.texts == "node-modules":
            files = texts_from_dir(os.path.join(args.node_modules, c["name"]))
        elif args.texts == "fetch":
            files = texts_from_tarball(c)
        else:
            files = []
        if not files:
            missing.append("%s@%s" % (c.get("name"), c.get("version")))
        label = licence_label(c)
        lines = ["=" * 78, "%s %s" % (c.get("name"), c.get("version")), "Licence: %s" % label]
        for lic in sorted(set(GPL_FAMILY.findall(label))):
            path = os.path.join(STORED_TEXTS, "%s.txt" % lic)
            if not os.path.isfile(path):
                raise SystemExit("make-notices: no text for %s (%s) in scripts/release/licence-texts" % (lic, c.get("name")))
            with open(path, encoding="utf-8") as f:
                stored[lic] = f.read()
            lines.append("Licence text: %s, at the end of this file" % lic)
        if not files:
            lines.append("Project: https://www.npmjs.com/package/%s" % c.get("name"))
        lines += ["=" * 78, ""]
        if files:
            for fn, text in files:
                lines += ["--- %s ---" % fn, text.rstrip("\n"), ""]
        else:
            lines += [NOT_FOUND, ""]
        blocks.append("\n".join(lines))
    for lic, text in sorted(stored.items()):
        blocks.append("\n".join(["=" * 78, "Licence text: %s" % lic, "=" * 78, "", text.rstrip("\n"), ""]))

    header = ("Third-party notices for the production dependencies of Porchlet.\n"
              "%d components. Source of the list: the release's SBOM (npm sbom --omit dev).\n"
              "Texts from: %s.\n\n" % (len(components), {"none": "no source (texts not included)",
                                                           "node-modules": "installed packages",
                                                           "fetch": "the lockfile's tarballs, checked by SHA-512"}[args.texts]))
    with open(args.out, "w", encoding="utf-8", newline="\n") as f:
        f.write(header + "\n".join(blocks))
    if missing:
        print("make-notices: no licence text for %d of %d components" % (len(missing), len(components)), file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
