#!/usr/bin/env python3
"""Tests for the lock lint (issues #53, #54). Run: python3 -I scripts/ci/lock-lint/test.py

pr42-files.sql is supabase/migrations/20261129000000_files.sql from PR #42 at ef46544, copied
unchanged. Its 14 lock clauses are removed one at a time; each removal must give exactly one new
finding, at the read that lost its lock. The expected findings below were listed by hand from the
migration, not from the lint's output.
"""
import hashlib
import os
import re
import shutil
import subprocess
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
LINT = os.path.join(HERE, "lint.py")
PR42 = os.path.join(HERE, "pr42-files.sql")
EDGE = os.path.join(HERE, "edge-cases.sql")
PR42_MD5 = "cfd6f061de1f26644b0b539f17c6a39b"
ROOT = os.path.dirname(os.path.dirname(os.path.dirname(HERE)))
BASELINE = os.path.join(HERE, "baseline.txt")
MIGRATIONS = os.path.join("supabase", "migrations")

SU, RF, SA = "public.start_upload", "public.register_file", "public.set_approval"
UB, LIVE = "private.upload_buckets", "private.upload_slot_live"

# Reads in checked functions that PR #42 leaves unlocked on purpose (a pre-check before any lock,
# an aggregate under the workspace or advisory lock, a row already share-locked): line -> (function,
# table). Each needs a "-- nolock: <reason>" once the lint is a gate.
UNLOCKED = {
    207: (LIVE, "public.workspace_members"),
    272: (UB, "storage.buckets"),
    393: (SU, "public.projects"),
    395: (SU, "public.workspace_members"),
    437: (SU, "private.upload_slots"),
    443: (SU, "private.upload_slots"),
    448: (SU, "public.files"),
    449: (SU, "private.upload_slots"),
    457: (SU, "private.upload_slots"),
    539: (RF, "private.upload_slots"),
    606: (RF, "public.files"),
    607: (RF, "private.upload_slots"),
}

# Line of each lock clause -> (line of the read it locks, function, table).
LOCKS = {
    269: (269, UB, "storage.buckets"),
    412: (412, SU, "public.workspaces"),
    418: (417, SU, "public.workspace_members"),
    423: (423, SU, "public.projects"),
    436: (434, SU, "private.upload_slots"),
    544: (544, RF, "public.workspaces"),
    548: (546, RF, "private.upload_slots"),
    557: (555, RF, "public.workspace_members"),
    568: (568, RF, "public.projects"),
    578: (576, RF, "storage.objects"),
    585: (583, RF, "storage.objects"),
    644: (642, SA, "public.files"),
    647: (646, SA, "public.workspace_members"),
    653: (653, SA, "public.projects"),
}

LOCK_RE = re.compile(r"\s+for (update skip locked|no key update|update|share)\b", re.I)
FINDING_RE = re.compile(r"^(.*):(\d+): (\S+): (\S+): ?(.*)$")


def run(path, *args):
    p = subprocess.run([sys.executable, "-I", LINT, *args, path], capture_output=True, text=True, timeout=60)
    findings = set()
    for line in p.stdout.splitlines():
        m = FINDING_RE.match(line)
        if m and m.group(1) == path:
            findings.add((int(m.group(2)), m.group(3), m.group(4), m.group(5)))
    return p.returncode, findings, p.stdout, p.stderr


def pr42_lines():
    with open(PR42, encoding="utf-8") as f:
        return f.read().split("\n")


def annotate(lines):
    out = list(lines)
    for n in UNLOCKED:
        out[n - 1] += "  -- nolock: deliberate in PR 42 (test)"
    return out


def write_tmp(lines):
    fd, path = tempfile.mkstemp(suffix=".sql")
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        f.write("\n".join(lines))
    return path


class Pr42(unittest.TestCase):
    def test_fixture_is_pr42_unchanged(self):
        with open(PR42, "rb") as f:
            self.assertEqual(hashlib.md5(f.read()).hexdigest(), PR42_MD5)
        found = {i + 1 for i, line in enumerate(pr42_lines()) if LOCK_RE.search(line)}
        self.assertEqual(found, set(LOCKS))

    def test_unannotated_reports_exactly_the_deliberate_unlocked_reads(self):
        code, findings, out, err = run(PR42)
        want = {(n, fn, "unlocked-read", t) for n, (fn, t) in UNLOCKED.items()}
        self.assertEqual(findings, want, out + err)
        self.assertEqual(code, 1)

    def test_annotated_is_clean(self):
        path = write_tmp(annotate(pr42_lines()))
        try:
            code, findings, out, err = run(path)
        finally:
            os.unlink(path)
        self.assertEqual(findings, set(), out + err)
        self.assertEqual(code, 0, out + err)

    def test_each_lock_removed_is_caught(self):
        base = annotate(pr42_lines())
        for lock_line, (read_line, fn, table) in sorted(LOCKS.items()):
            with self.subTest(lock_line=lock_line):
                lines = list(base)
                lines[lock_line - 1], n = LOCK_RE.subn("", lines[lock_line - 1], count=1)
                self.assertEqual(n, 1)
                path = write_tmp(lines)
                try:
                    code, findings, out, err = run(path)
                finally:
                    os.unlink(path)
                self.assertEqual(findings, {(read_line, fn, "unlocked-read", table)}, out + err)
                self.assertEqual(code, 1)

    def test_summary_counts_the_14_locked_reads(self):
        code, _, out, err = run(PR42, "--summary")
        locked = [int(m.group(1)) for m in re.finditer(r"^summary: \S+: reads=\d+ locked=(\d+) ", out, re.M)]
        self.assertTrue(locked, out + err)
        self.assertEqual(sum(locked), 14, out)


def run_migrations(root, baseline):
    """The lint as CI runs it: every migration in order, paths relative to the repository root."""
    paths = sorted(os.path.join(MIGRATIONS, f) for f in os.listdir(os.path.join(root, MIGRATIONS))
                   if f.endswith(".sql"))
    p = subprocess.run([sys.executable, "-I", LINT, "--baseline", baseline, *paths], cwd=root,
                       capture_output=True, text=True, timeout=60)
    return p.returncode, p.stdout, p.stderr


class Migrations(unittest.TestCase):
    """The gate on the real migrations (issue #54): clean with the reviewed baseline, and a planted
    missing lock, a stale baseline entry or a baseline entry with no reason each fail it."""

    def copy_repo(self):
        tmp = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, tmp)
        shutil.copytree(os.path.join(ROOT, MIGRATIONS), os.path.join(tmp, MIGRATIONS))
        return tmp

    def baseline_lines(self):
        with open(BASELINE, encoding="utf-8") as f:
            return f.read().split("\n")

    def write(self, root, lines):
        path = os.path.join(root, "baseline.txt")
        with open(path, "w", encoding="utf-8") as f:
            f.write("\n".join(lines))
        return path

    def test_main_migrations_pass_with_the_baseline(self):
        code, out, err = run_migrations(ROOT, BASELINE)
        self.assertEqual((code, out), (0, ""), out + err)

    def test_planted_missing_lock_fails(self):
        root = self.copy_repo()
        d = os.path.join(root, MIGRATIONS)
        # The last migration that defines create_invitation is the version the lint checks.
        last = [f for f in sorted(os.listdir(d))
                if "function public.create_invitation" in open(os.path.join(d, f), encoding="utf-8").read()][-1]
        path = os.path.join(d, last)
        with open(path, encoding="utf-8") as f:
            text = f.read()
        planted, n = re.subn(r"(from public\.workspaces w where w\.id = p_workspace_id) for no key update",
                             r"\1", text, count=1)
        self.assertEqual(n, 1)
        with open(path, "w", encoding="utf-8") as f:
            f.write(planted)
        code, out, err = run_migrations(root, BASELINE)
        self.assertEqual(code, 1, out + err)
        lines = out.splitlines()
        self.assertEqual(len(lines), 1, out)
        self.assertRegex(lines[0], r": public\.create_invitation: unlocked-read: public\.workspaces$")

    def test_stale_baseline_entry_fails(self):
        root = self.copy_repo()
        lines = self.baseline_lines() + [
            "supabase/migrations/20261125010000_workspaces.sql:1: public.gone: unlocked-read: public.t  # was fixed"]
        code, out, err = run_migrations(root, self.write(root, lines))
        self.assertEqual(code, 1, out + err)
        self.assertIn("baseline-stale", out)
        self.assertIn("public.gone", out)

    def test_baseline_entry_for_a_new_migration_fails(self):
        # The baseline holds only migrations from before the gate; a new one uses "-- nolock:".
        root = self.copy_repo()
        new = os.path.join(root, MIGRATIONS, "20270101000000_new.sql")
        with open(new, "w", encoding="utf-8") as f:
            f.write("create function public.n() returns void language plpgsql security definer\n"
                    "set search_path = '' as $$\nbegin\n  perform 1 from public.t;\n"
                    "  insert into public.t values (1);\nend;\n$$;\n")
        entry = "supabase/migrations/20270101000000_new.sql:4: public.n: unlocked-read: public.t"
        code, out, err = run_migrations(root, self.write(root, self.baseline_lines() + [entry + "  # reason"]))
        self.assertEqual(code, 1, out + err)
        self.assertIn("baseline-new", out)
        self.assertIn(entry, out)

    def test_baseline_entry_without_reason_fails(self):
        root = self.copy_repo()
        lines = self.baseline_lines()
        i = next(i for i, line in enumerate(lines) if line.strip() and not line.startswith("#"))
        lines[i] = lines[i].split("  #", 1)[0]
        code, out, err = run_migrations(root, self.write(root, lines))
        self.assertEqual(code, 1, out + err)
        self.assertIn("baseline-reason", out)


class EdgeCases(unittest.TestCase):
    def test_edge_cases(self):
        with open(EDGE, encoding="utf-8") as f:
            text = f.read()
        cases = re.findall(r"^-- (e\d\d) expect: (\S+)(?: (\S+) \()?", text, re.M)
        self.assertEqual(len(cases), 34)
        code, findings, out, err = run(EDGE)
        self.assertEqual(code, 1, out + err)
        for case, kind, detail in cases:
            with self.subTest(case=case):
                got = {(k, d) for (_, fn, k, d) in findings
                       if fn in (f"public.{case}", f"private.{case}_helper", f"private.{case}",
                                 f"public.{case}_old")}
                want = set() if kind == "none" else {(kind, detail)}
                self.assertEqual(got, want, out)

    def test_unterminated_body_is_a_parse_failure(self):
        path = write_tmp(["create function public.x() returns void language plpgsql security definer",
                          "set search_path = '' as $$ begin insert into public.t values (1); end;"])
        try:
            code, findings, out, err = run(path)
        finally:
            os.unlink(path)
        self.assertEqual(code, 2, out + err)
        self.assertIn("parse", err.lower())

    def test_truncated_or_unreadable_input_is_a_parse_failure(self):
        for text in ("create function public", "select 1;\ncreate", "create function public.f(",
                     "alter function public.f",
                     "create function public.f() returns void language sql as E'select 1';",
                     "alter function public.not_here() security definer;",
                     "alter routine public.not_here() rename to x;"):
            with self.subTest(text=text):
                path = write_tmp([text])
                try:
                    code, _, out, err = run(path)
                finally:
                    os.unlink(path)
                self.assertEqual(code, 2, out + err)
                self.assertNotIn("Traceback", err)
        code, _, out, err = run(os.path.join(HERE, "no-such-file.sql"))
        self.assertEqual(code, 2, out + err)
        self.assertNotIn("Traceback", err)


if __name__ == "__main__":
    unittest.main(verbosity=2)
