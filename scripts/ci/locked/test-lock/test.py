#!/usr/bin/env python3
"""Tests for the test lock gate (ADR 0049). Run: python3 -I scripts/ci/test-lock/test.py
(locked: merged as scripts/ci/locked/test-lock/test.py before gate.py, moved there unchanged).

Each case builds a temporary repository: main with a locked test, an app file and a live test,
then a branch that changes them, and checks the gate's exact findings and exit code.
"""
import os
import subprocess
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = subprocess.run(("git", "-C", HERE, "rev-parse", "--show-toplevel"), check=True,
                      capture_output=True, text=True).stdout.strip()
GATE = os.path.join(ROOT, "scripts", "ci", "test-lock", "gate.py")
LOCKED = "supabase/tests/locked/150_approvals.test.sql"
LIVE = "supabase/tests/database/150_approvals.test.sql"
E2E_LOCKED = "e2e/locked/approvals.spec.ts"


class Repo:
    def __init__(self, d):
        self.d = d
        self.git("init", "-q", "-b", "main")
        self.git("config", "user.email", "t@example.test")
        self.git("config", "user.name", "t")
        self.write(LOCKED, "select plan(1);\n")
        self.write(E2E_LOCKED, "test('x', () => {});\n")
        self.write("src/app/page.tsx", "export default 1;\n")
        self.write("supabase/tests/database/120_files.test.sql", "select plan(2);\n")
        self.commit("main")
        self.git("checkout", "-q", "-b", "pr")

    def git(self, *a):
        return subprocess.run(("git", "-C", self.d) + a, check=True, capture_output=True, text=True).stdout

    def write(self, p, s):
        full = os.path.join(self.d, p)
        os.makedirs(os.path.dirname(full), exist_ok=True)
        with open(full, "w") as f:
            f.write(s)

    def rm(self, p):
        self.git("rm", "-q", p)

    def mv(self, a, b):
        os.makedirs(os.path.dirname(os.path.join(self.d, b)), exist_ok=True)
        self.git("mv", a, b)

    def commit(self, m):
        self.git("add", "-A")
        self.git("commit", "-q", "-m", m)

    def gate(self, *extra):
        r = subprocess.run((sys.executable, "-I", GATE, "--base", "main") + extra, cwd=self.d,
                           capture_output=True, text=True)
        lines = sorted(tuple(l.split(": ")[:2]) for l in r.stdout.splitlines() if l)
        return r.returncode, lines


class Gate(unittest.TestCase):
    def setUp(self):
        self.t = tempfile.TemporaryDirectory()
        self.r = Repo(self.t.name)

    def tearDown(self):
        self.t.cleanup()

    def test_test_only_pr_may_change_anything(self):
        self.r.write(LOCKED, "select plan(2);\n")
        self.r.write("e2e/locked/new.spec.ts", "x\n")
        self.r.rm("supabase/tests/database/120_files.test.sql")
        self.r.write("docs/process.md", "x\n")
        self.r.commit("tests")
        self.assertEqual(self.r.gate(), (0, []))

    def test_code_pr_with_intact_moves_passes(self):
        self.r.mv(LOCKED, LIVE)
        self.r.mv(E2E_LOCKED, "e2e/approvals.spec.ts")
        self.r.write("src/app/page.tsx", "export default 2;\n")
        self.r.write("supabase/migrations/20261206000000_approvals.sql", "create table a ();\n")
        self.r.commit("code")
        self.assertEqual(self.r.gate(), (0, []))

    def test_code_pr_editing_a_moved_locked_test_fails(self):
        self.r.mv(LOCKED, LIVE)
        self.r.write(LIVE, "select plan(0);\n")
        self.r.write("src/app/page.tsx", "export default 2;\n")
        self.r.commit("code")
        self.assertEqual(self.r.gate(), (1, [(LIVE, "test-with-code"), (LOCKED, "locked-edited")]))

    def test_code_pr_editing_a_locked_test_in_place_fails(self):
        self.r.write(LOCKED, "select plan(0);\n")
        self.r.write("src/app/page.tsx", "export default 2;\n")
        self.r.commit("code")
        self.assertEqual(self.r.gate(), (1, [(LOCKED, "test-with-code")]))

    def test_code_pr_deleting_a_locked_test_fails(self):
        self.r.rm(LOCKED)
        self.r.write("src/app/page.tsx", "export default 2;\n")
        self.r.commit("code")
        self.assertEqual(self.r.gate(), (1, [(LOCKED, "locked-edited")]))

    def test_code_pr_adding_or_editing_live_tests_fails(self):
        self.r.write("supabase/tests/database/120_files.test.sql", "select plan(3);\n")
        self.r.write("e2e/new.spec.ts", "x\n")
        self.r.write("scripts/ci/lock-lint/test.py", "x\n")
        self.r.write("supabase/migrations/20261206000000_x.sql", "select 1;\n")
        self.r.commit("code")
        self.assertEqual(self.r.gate(), (1, [("e2e/new.spec.ts", "test-with-code"),
                                             ("scripts/ci/lock-lint/test.py", "test-with-code"),
                                             ("supabase/tests/database/120_files.test.sql", "test-with-code")]))

    def test_one_locked_file_moves_to_one_place_only(self):
        self.r.mv(LOCKED, LIVE)
        self.r.write("supabase/tests/database/151_copy.test.sql", "select plan(1);\n")
        self.r.write("src/app/page.tsx", "export default 2;\n")
        self.r.commit("code")
        self.assertEqual(self.r.gate(), (1, [("supabase/tests/database/151_copy.test.sql", "test-with-code")]))

    def test_ci_workflow_counts_as_code(self):
        self.r.write(".github/workflows/ci.yml", "x\n")
        self.r.write("e2e/new.spec.ts", "x\n")
        self.r.commit("code")
        self.assertEqual(self.r.gate(), (1, [("e2e/new.spec.ts", "test-with-code")]))

    def test_a_locked_test_moved_to_the_wrong_place_fails(self):
        self.r.mv(LOCKED, "supabase/tests/misc/150_approvals.test.sql")
        self.r.write("src/app/page.tsx", "export default 2;\n")
        self.r.commit("code")
        self.assertEqual(self.r.gate(), (1, [("supabase/tests/locked/150_approvals.test.sql", "locked-edited"),
                                             ("supabase/tests/misc/150_approvals.test.sql", "test-with-code")]))

    def test_label_turns_findings_into_notes(self):
        self.r.write(LOCKED, "select plan(0);\n")
        self.r.write("src/app/page.tsx", "export default 2;\n")
        self.r.commit("code")
        self.assertEqual(self.r.gate("--allow-test-change"), (0, [(LOCKED, "test-with-code")]))

    def test_bad_base_is_a_git_error(self):
        r = subprocess.run((sys.executable, "-I", GATE, "--base", "nope"), cwd=self.r.d,
                           capture_output=True, text=True)
        self.assertEqual(r.returncode, 2)


if __name__ == "__main__":
    unittest.main()
