#!/usr/bin/env python3
"""Test lock gate (ADR 0049, docs/process.md): tests are written, reviewed and merged before the
code that makes them pass, and that code can't change them. CI runs it in the Lint job on pull
requests, against the merge commit's main parent:

  python3 -I scripts/ci/test-lock/gate.py --base HEAD^1 [--allow-test-change]

Usage: python3 -I scripts/ci/test-lock/gate.py --base REV [--head REV] [--allow-test-change]

Each changed path between the merge base of base and head, and head, is one of:
  test   supabase/tests/**, e2e/**, playwright*.config.ts, scripts/ci/db-race-check.sh,
         scripts/ci/**/test*.py, scripts/ci/**/test-*.sh, scripts/ci/locked/**/test*.sh
         (locked tests are tests under a locked/ folder)
  docs   docs/**, *.md, LICENSE, .github/ISSUE_TEMPLATE/**, .github/pull_request_template.md
  code   anything else (app code, migrations, gate scripts, CI workflows, package files)

A PR that changes no code may change tests freely: that is how tests are written and locked. A PR
that changes code may touch tests in one way only: move a locked test, byte for byte, to its one live
path (supabase/tests/locked/X -> supabase/tests/database/X, supabase/tests/locked/race/X ->
supabase/tests/race/X, e2e/locked/X -> e2e/X, scripts/ci/locked/T/X -> scripts/ci/T/X). Anything else is:
  test-with-code  a test added, edited or deleted in a PR that also changes code
  locked-edited   a locked test moved out with other content than it had on main
The owner's label `test-change-approved` passes --allow-test-change, which reports the findings
as notes and exits 0 (docs/process.md, "When a locked test is wrong").
Output: PATH: KIND: DETAIL. Exit 0 clean, 1 findings, 2 a git error.
"""
import argparse
import fnmatch
import os
import subprocess
import sys

TEST_GLOBS = ("supabase/tests/*", "e2e/*", "playwright*.config.ts", "scripts/ci/db-race-check.sh",
              "scripts/ci/*/test*.py", "scripts/ci/test-*.sh", "scripts/ci/*/test-*.sh",
              "scripts/ci/locked/*/test*.sh")
DOC_GLOBS = ("docs/*", "*.md", "LICENSE", ".github/ISSUE_TEMPLATE/*", ".github/pull_request_template.md")


def kind(path):
    # fnmatch's * also matches "/", so a scripts/ci glob alone would let a code file in a folder
    # named test-* pass as a test: the file name itself must start with "test" there.
    if any(fnmatch.fnmatch(path, g) for g in TEST_GLOBS) and (
            not path.startswith("scripts/ci/") or path == "scripts/ci/db-race-check.sh"
            or os.path.basename(path).startswith("test")):
        return "test"
    if any(fnmatch.fnmatch(path, g) for g in DOC_GLOBS):
        return "docs"
    return "code"


def locked(path):
    return kind(path) == "test" and "/locked/" in "/" + path


def live_path(path):
    """Where a locked test goes when it moves: the one place docs/process.md names for it."""
    if path.startswith("supabase/tests/locked/race/"):
        return path.replace("supabase/tests/locked/race/", "supabase/tests/race/", 1)
    if path.startswith("supabase/tests/locked/"):
        return path.replace("supabase/tests/locked/", "supabase/tests/database/", 1)
    return path.replace("/locked/", "/", 1)  # e2e/locked/X -> e2e/X; scripts/ci/locked/T/X -> scripts/ci/T/X


def git(*args):
    r = subprocess.run(("git",) + args, capture_output=True, text=True)
    if r.returncode != 0:
        print("git %s: %s" % (" ".join(args), r.stderr.strip()), file=sys.stderr)
        sys.exit(2)
    return r.stdout


def blob(rev, path):
    out = git("ls-tree", rev, "--", path).split()
    return out[2] if len(out) >= 3 else None


def findings(base, head):
    mb = git("merge-base", base, head).strip()
    changes = []  # (status, path)
    for line in git("diff", "--no-renames", "--name-status", "-z", mb, head).split("\0"):
        if line:
            changes.append(line)
    pairs = list(zip(changes[0::2], changes[1::2]))
    if not any(kind(p) == "code" for _, p in pairs):
        return []
    deleted = {p: blob(mb, p) for s, p in pairs if s == "D" and locked(p)}
    added = {p: blob(head, p) for s, p in pairs if s == "A" and kind(p) == "test" and not locked(p)}
    moved_from, moved_to = set(), set()
    for src, b in deleted.items():
        dst = live_path(src)
        if dst in added and added[dst] == b and dst not in moved_to:
            moved_from.add(src)
            moved_to.add(dst)
    out = []
    for status, path in pairs:
        if kind(path) != "test" or path in moved_from or path in moved_to:
            continue
        if status == "D" and locked(path):
            out.append((path, "locked-edited", "moved or deleted, and no new test has its content from main"))
        else:
            verb = {"A": "added", "M": "edited", "D": "deleted", "T": "type changed"}.get(status, status)
            out.append((path, "test-with-code", "test %s in a PR that also changes code" % verb))
    return out


def main(argv):
    ap = argparse.ArgumentParser()
    ap.add_argument("--base", required=True)
    ap.add_argument("--head", default="HEAD")
    ap.add_argument("--allow-test-change", action="store_true")
    a = ap.parse_args(argv)
    found = findings(a.base, a.head)
    for path, k, detail in found:
        print("%s: %s: %s%s" % (path, k, detail, " (allowed by test-change-approved)" if a.allow_test_change else ""))
    return 1 if found and not a.allow_test_change else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
