#!/usr/bin/env python3
"""Settings doc check (ADR 0060 decision 3, spec #195 D8, issue #199).

Run: python3 -I scripts/ci/settings-doc/check.py [--root DIR]

Scans DIR/src (.ts and .tsx, recursively) for env vars the app reads, as `process.env.NAME` or, for
the env helper pattern (a function taking `env: Env`, as in src/lib/visitor-ip.ts), as `env.NAME`.
Each NAME must be the first cell of a table row in DIR/docs/settings.md and appear in
DIR/.env.example as `NAME=` or, for an optional var, as `# NAME=`. NODE_ENV and NEXT_RUNTIME are
framework variables and are ignored. Code outside src/ is not scanned.
Exit 0 when complete; otherwise 1 and every missing name is printed.
"""
import argparse
import os
import re
import sys

IGNORED = {"NODE_ENV", "NEXT_RUNTIME"}
READ = re.compile(r"(?:\bprocess\.env\.|(?<![\w.$])env\.)([A-Z][A-Z0-9_]*)\b")


def env_vars_read(src):
    found = {}
    for base, _dirs, files in os.walk(src):
        for name in sorted(files):
            if not name.endswith((".ts", ".tsx")):
                continue
            path = os.path.join(base, name)
            with open(path, encoding="utf-8") as f:
                for var in READ.findall(f.read()):
                    if var not in IGNORED:
                        found.setdefault(var, path)
    return found


def read_text(path):
    try:
        with open(path, encoding="utf-8") as f:
            return f.read()
    except OSError:
        return None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--root", default=".")
    root = ap.parse_args().root
    found = env_vars_read(os.path.join(root, "src"))
    doc = read_text(os.path.join(root, "docs", "settings.md"))
    example = read_text(os.path.join(root, ".env.example"))
    problems = []
    if doc is None:
        problems.append("docs/settings.md is missing")
    if example is None:
        problems.append(".env.example is missing")
    documented = set(re.findall(r"^\|\s*`?([A-Z][A-Z0-9_]*)`?\s*\|", doc or "", re.M))
    exampled = set(re.findall(r"^\s*(?:#\s*)?([A-Z][A-Z0-9_]*)=", example or "", re.M))
    for var in sorted(found):
        where = os.path.relpath(found[var], root)
        if doc is not None and var not in documented:
            problems.append("%s (read in %s) is not the first cell of a table row in docs/settings.md" % (var, where))
        if example is not None and var not in exampled:
            problems.append("%s (read in %s) is not set (`%s=` or `# %s=`) in .env.example" % (var, where, var, var))
    for p in problems:
        print("settings-doc: " + p)
    if problems:
        return 1
    print("settings-doc: %d env vars read by src/ are documented" % len(found))
    return 0


if __name__ == "__main__":
    sys.exit(main())
