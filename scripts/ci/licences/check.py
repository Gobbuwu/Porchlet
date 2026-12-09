#!/usr/bin/env python3
"""Licence check on the production dependencies (spec #195 D9, ADR 0059 decision 6, threat T9).

Usage: python3 -I scripts/ci/licences/check.py --sbom <cyclonedx.json> --exceptions <file>

Reads the CycloneDX SBOM that `npm sbom --omit dev` writes. Every component's licence ids must all be
in ALLOWED, unless the component's name is listed in the exceptions file. Exceptions file: one
`<package-name> <reason...>` per line; blank lines and lines starting with `#` are ignored; a line
with no reason fails the run, even when the package would pass anyway (an exception without a reason
is not reviewable). Licence expressions are read as npm writes them (`A AND B`): every id in the
expression must be allowed. `OR` and `WITH` are read the same way, which can only refuse more than
the licence text requires, never less; a refused component then gets an exception with a reason.
A component with no licence is refused. Exit 0 when nothing is refused, 1 otherwise; the output
names every refused component and every exceptions line without a reason.
"""
import argparse
import json
import re
import sys

ALLOWED = frozenset({"MIT", "ISC", "BSD-2-Clause", "BSD-3-Clause", "Apache-2.0", "0BSD", "BlueOak-1.0.0"})
OPERATORS = frozenset({"AND", "OR", "WITH"})


def licence_ids(component):
    """The licence ids of a component, or None when it states none (or one that has no id)."""
    entries = component.get("licenses") or []
    ids = []
    for entry in entries:
        if "expression" in entry:
            tokens = re.findall(r"[^\s()]+", str(entry["expression"]))
            ids.extend(t for t in tokens if t.upper() not in OPERATORS)
        elif isinstance(entry.get("license"), dict) and entry["license"].get("id"):
            ids.append(entry["license"]["id"])
        else:
            ids.append("(no id: %s)" % json.dumps(entry.get("license", entry), sort_keys=True))
    return ids or None


def read_exceptions(path):
    """({package: reason}, [package named without a reason])"""
    reasons, bad = {}, []
    with open(path, encoding="utf-8") as f:
        for raw in f:
            line = raw.strip()
            if not line or line.startswith("#"):
                continue
            parts = line.split(None, 1)
            if parts[0] in reasons:
                bad.append(parts[0] + " (listed twice)")
            elif len(parts) < 2 or not parts[1].strip():
                bad.append(parts[0])
            else:
                reasons[parts[0]] = parts[1].strip()
    return reasons, bad


def main(argv):
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--sbom", required=True)
    ap.add_argument("--exceptions", required=True)
    args = ap.parse_args(argv)

    with open(args.sbom, encoding="utf-8") as f:
        components = json.load(f).get("components", [])
    reasons, bad_lines = read_exceptions(args.exceptions)

    problems = ["exceptions line without a reason or listed twice: %s" % name for name in bad_lines]
    used = set()
    for c in components:
        name = c.get("name", "(unnamed)")
        if c.get("group") and not name.startswith(c["group"] + "/"):
            name = c["group"] + "/" + name  # npm writes scoped names whole; other tools split the scope
        ids = licence_ids(c)
        if name in reasons:
            used.add(name)
            continue
        if ids is None:
            problems.append("no licence: %s %s" % (name, c.get("version", "")))
        elif not all(i in ALLOWED for i in ids):
            bad = sorted({i for i in ids if i not in ALLOWED})
            problems.append("licence not allowed: %s %s (%s)" % (name, c.get("version", ""), ", ".join(bad)))

    for name in sorted(set(reasons) - used):
        print("note: exception for a package not in the SBOM (remove it?): %s" % name)
    if problems:
        print("licence check FAILED:")
        for p in problems:
            print("  " + p)
        print("allowed: %s; others need a line with a reason in the exceptions file" % ", ".join(sorted(ALLOWED)))
        return 1
    print("licence check ok: %d components, %d excepted" % (len(components), len(used)))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
