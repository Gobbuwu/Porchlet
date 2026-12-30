#!/usr/bin/env python3
"""Page weight limits (spec #299 D18, ADR 0073 decision 6).

  python3 -I scripts/ci/page-weight/check.py --app src/app --measure DIR

DIR is what scripts/ci/page-weight/collect.spec.ts saved: measurement.json and the bodies it names.
What counts is decided here, where test.py can check it without a browser.
"""
import argparse
import gzip
import json
import os
import re
import sys
from urllib.parse import urlsplit

KB = 1000  # the stricter reading of "KB"
# type: (label, limit in KB, gzipped on the wire, how to fix)
KINDS = {
    "script": ("JavaScript", 165, True, "send less to the browser: keep the component on the server, or import it only when it is used."),
    "stylesheet": ("CSS", 15, True, "remove unused rules from src/app/globals.css."),
    "font": ("fonts", 80, False, "subset the font or drop a weight or typeface."),
    "image": ("scene pictures", 60, False, "render the picture smaller or compress it more, and load one size per screen."),
}


def app_routes(app):
    found = []
    for folder, _, files in os.walk(app):
        if any(re.fullmatch(r"page\.[jt]sx?", f) for f in files):
            parts = os.path.relpath(folder, app).split(os.sep)
            found.append("/" + "/".join(p for p in parts if p != "." and not p.startswith(("(", "@"))))
    return sorted(found)


def is_that_route(path, route):
    pattern = re.sub(r"\\\[[^/]+?\\\]", "[^/]+", re.escape(route))
    return re.fullmatch(pattern, urlsplit(path).path) is not None


def weigh(page, folder):
    """{type: [(bytes, url)]}, largest first; a URL counts once on a page."""
    files = {kind: {} for kind in KINDS}
    for f in page["files"]:
        kind, url = f["type"], urlsplit(f["url"])
        if kind not in KINDS:
            continue
        # A client's own files are not part of the page's design, and browsers fetch the icon by themselves.
        if kind == "image" and (url.path.startswith("/files/") or url.path == "/favicon.ico"):
            continue
        with open(os.path.join(folder, f["file"]), "rb") as body:
            data = body.read()
        name = url.path + ("?" + url.query if url.query else "")
        files[kind][name] = len(gzip.compress(data, 6) if KINDS[kind][2] else data)
    return {kind: sorted(((n, u) for u, n in found.items()), reverse=True) for kind, found in files.items()}


def main(argv):
    ap = argparse.ArgumentParser()
    ap.add_argument("--app", required=True)
    ap.add_argument("--measure", required=True)
    a = ap.parse_args(argv)
    with open(os.path.join(a.measure, "measurement.json")) as f:
        pages = json.load(f)["pages"]
    failures, measured = [], set()
    print("| Page | As | JavaScript KB (gzip) | CSS KB (gzip) | Fonts KB | Scene pictures KB |")
    print("|---|---|---|---|---|---|")
    for page in pages:
        route, name = page["route"], page["name"]
        if not is_that_route(page["path"], route):
            failures.append("FAIL %s: as %s, the visit ended on %s, so this page was not measured. "
                            "Fix: give the collector the session or data the page needs." % (route, name, page["path"]))
            continue
        measured.add(route)
        files = weigh(page, a.measure)
        totals = {kind: sum(n for n, _ in found) for kind, found in files.items()}
        print("| %s | %s | %s |" % (route, name, " | ".join("%.1f" % (totals[k] / KB) for k in KINDS)))
        if not totals["script"]:
            failures.append("FAIL %s: as %s, no JavaScript was recorded, so the measurement is broken. "
                            "Fix: check what the collector listens to." % (route, name))
        for kind, (label, limit, _, fix) in KINDS.items():
            if totals[kind] > limit * KB:
                listed = ", ".join("%s (%.1f KB)" % (u, n / KB) for n, u in files[kind])
                failures.append("FAIL %s: as %s, %s is %.1f KB, over the %d KB limit. Files, largest first: %s. Fix: %s"
                                % (route, name, label, totals[kind] / KB, limit, listed, fix))
    for route in app_routes(a.app):
        if route not in measured:
            failures.append("FAIL %s: not measured. Fix: add a visit to scripts/ci/page-weight/collect.spec.ts." % route)
    for line in failures:
        print(line)
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
