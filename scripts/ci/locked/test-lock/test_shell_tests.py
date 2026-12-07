#!/usr/bin/env python3
"""Tests for the test lock gate (ADR 0049, #155): shell tests are tests to the gate. Run:
python3 -I scripts/ci/test-lock/test_shell_tests.py
(locked: merged as scripts/ci/locked/test-lock/test_shell_tests.py before the gate change, moved to
scripts/ci/test-lock/ unchanged.)

Tests are `scripts/ci/test-*.sh`, `scripts/ci/**/test-*.sh` (live, one folder down or deeper) and
`scripts/ci/locked/**/test*.sh` (locked). Before the change only `scripts/ci/test-*.sh` counted, so a
code PR could edit `scripts/ci/reset-2fa/test-reset-2fa.sh` or its locked copy without a finding.
Each case builds a temporary repository like scripts/ci/test-lock/test.py does.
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
LOCKED_SH = "scripts/ci/locked/reset-2fa/test-reset-2fa.sh"
LIVE_SH = "scripts/ci/reset-2fa/test-reset-2fa.sh"
NEW_LOCKED = "scripts/ci/locked/newtool/test-newtool.sh"
NEW_LIVE = "scripts/ci/newtool/test-newtool.sh"
TOP_SH = "scripts/ci/test-check-dco.sh"
CODE = "src/app/page.tsx"


class Repo:
    def __init__(self, d):
        self.d = d
        self.git("init", "-q", "-b", "main")
        self.git("config", "user.email", "t@example.test")
        self.git("config", "user.name", "t")
        self.write(LOCKED_SH, "#!/usr/bin/env bash\necho locked\n")
        self.write(LIVE_SH, "#!/usr/bin/env bash\necho live\n")
        self.write(NEW_LOCKED, "#!/usr/bin/env bash\necho new\n")
        self.write(TOP_SH, "#!/usr/bin/env bash\necho top\n")
        self.write("scripts/ci/check-dco.sh", "#!/usr/bin/env bash\necho gate\n")
        self.write(CODE, "export default 1;\n")
        self.commit("main")
        self.git("checkout", "-q", "-b", "pr")

    def git(self, *a):
        return subprocess.run(("git", "-C", self.d) + a, check=True, capture_output=True, text=True).stdout

    def write(self, p, s):
        full = os.path.join(self.d, p)
        os.makedirs(os.path.dirname(full), exist_ok=True)
        with open(full, "w") as f:
            f.write(s)

    def mv(self, a, b):
        os.makedirs(os.path.dirname(os.path.join(self.d, b)), exist_ok=True)
        self.git("mv", a, b)

    def commit(self, m):
        self.git("add", "-A")
        self.git("commit", "-q", "-m", m)

    def gate(self):
        r = subprocess.run((sys.executable, "-I", GATE, "--base", "main"), cwd=self.d,
                           capture_output=True, text=True)
        lines = sorted(tuple(l.split(": ")[:2]) for l in r.stdout.splitlines() if l)
        return r.returncode, lines


class ShellTests(unittest.TestCase):
    def setUp(self):
        self.t = tempfile.TemporaryDirectory()
        self.r = Repo(self.t.name)

    def tearDown(self):
        self.t.cleanup()

    def test_code_pr_editing_a_locked_shell_test_in_place_fails(self):
        self.r.write(LOCKED_SH, "#!/usr/bin/env bash\necho changed\n")
        self.r.write(CODE, "export default 2;\n")
        self.r.commit("code")
        self.assertEqual(self.r.gate(), (1, [(LOCKED_SH, "test-with-code")]))

    def test_code_pr_editing_a_live_shell_test_in_a_tool_folder_fails(self):
        self.r.write(LIVE_SH, "#!/usr/bin/env bash\necho changed\n")
        self.r.write(CODE, "export default 2;\n")
        self.r.commit("code")
        self.assertEqual(self.r.gate(), (1, [(LIVE_SH, "test-with-code")]))

    def test_code_pr_editing_a_top_level_shell_test_fails(self):
        self.r.write(TOP_SH, "#!/usr/bin/env bash\necho changed\n")
        self.r.write(CODE, "export default 2;\n")
        self.r.commit("code")
        self.assertEqual(self.r.gate(), (1, [(TOP_SH, "test-with-code")]))

    def test_code_pr_editing_a_shell_test_while_moving_it_fails(self):
        self.r.mv(NEW_LOCKED, NEW_LIVE)
        self.r.write(NEW_LIVE, "#!/usr/bin/env bash\necho changed\n")
        self.r.write(CODE, "export default 2;\n")
        self.r.commit("code")
        self.assertEqual(self.r.gate(), (1, [(NEW_LOCKED, "locked-edited"), (NEW_LIVE, "test-with-code")]))

    def test_code_pr_moving_a_locked_shell_test_intact_passes(self):
        self.r.mv(NEW_LOCKED, NEW_LIVE)
        self.r.write(CODE, "export default 2;\n")
        self.r.commit("code")
        self.assertEqual(self.r.gate(), (0, []))

    def test_pr_changing_shell_tests_and_no_code_passes(self):
        self.r.write(LOCKED_SH, "#!/usr/bin/env bash\necho changed\n")
        self.r.write(LIVE_SH, "#!/usr/bin/env bash\necho changed\n")
        self.r.commit("tests")
        self.assertEqual(self.r.gate(), (0, []))

    def test_other_shell_scripts_stay_code(self):
        self.r.write("scripts/ci/check-dco.sh", "#!/usr/bin/env bash\necho changed\n")
        self.r.write("scripts/ci/locked/reset-2fa/helper.sh", "#!/usr/bin/env bash\necho helper\n")
        self.r.commit("code")
        self.assertEqual(self.r.gate(), (0, []))


if __name__ == "__main__":
    unittest.main()
