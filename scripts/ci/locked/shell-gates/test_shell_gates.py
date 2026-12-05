#!/usr/bin/env python3
"""Locked tests for issue #57 (ADR 0049): shellcheck in the Lint job, and a self-test per gate
script. AC1: the Lint job runs shellcheck over scripts/**/*.sh and it is clean. AC2: every gate
script under scripts/ci/ has scripts/ci/test-<name>.sh, and those that need no services pass.
Run: python3 -I scripts/ci/locked/shell-gates/test_shell_gates.py (moves to scripts/ci/shell-gates/).
"""
import glob
import os
import re
import shutil
import subprocess
import unittest

ROOT = subprocess.run(("git", "rev-parse", "--show-toplevel"), capture_output=True, text=True,
                      cwd=os.path.dirname(os.path.abspath(__file__))).stdout.strip()
# Gate scripts: every scripts/ci/*.sh that is not itself a self-test or a helper that gates nothing.
HELPERS = {"in-playwright-image.sh"}
# Self-tests that need no running stack (the others need Supabase or Docker and run in their jobs).
NO_SERVICES = {"check-dco.sh", "check-secret-key-use.sh", "check-client-bundle.sh", "check-supabase-ports.sh"}


def gate_scripts():
    return sorted(os.path.basename(p) for p in glob.glob(os.path.join(ROOT, "scripts/ci/*.sh"))
                  if not os.path.basename(p).startswith("test-") and os.path.basename(p) not in HELPERS)


class ShellGates(unittest.TestCase):
    def test_lint_job_runs_shellcheck_on_every_script(self):
        ci = open(os.path.join(ROOT, ".github/workflows/ci.yml")).read()
        lint = ci[ci.index("\n  lint:"):] if "\n  lint:" in ci else ci
        lint = lint[: lint.find("\n  build:")] if "\n  build:" in lint else lint
        self.assertRegex(lint, r"shellcheck[^\n]*scripts", "the Lint job has a shellcheck step over scripts/")

    def test_shellcheck_is_clean(self):
        if not shutil.which("shellcheck"):
            self.skipTest("shellcheck is installed on the CI runner, not here")
        files = sorted(glob.glob(os.path.join(ROOT, "scripts/**/*.sh"), recursive=True))
        r = subprocess.run(["shellcheck", *files], capture_output=True, text=True)
        self.assertEqual(r.returncode, 0, r.stdout)

    def test_every_gate_script_has_a_self_test(self):
        missing = [s for s in gate_scripts() if not os.path.isfile(os.path.join(ROOT, "scripts/ci/test-" + s))]
        self.assertEqual(missing, [], "gate scripts with no scripts/ci/test-<name>.sh")

    def test_self_tests_that_need_no_services_pass_and_say_which_inputs_fail(self):
        for s in sorted(NO_SERVICES & set(gate_scripts())):
            path = os.path.join(ROOT, "scripts/ci/test-" + s)
            self.assertTrue(os.path.isfile(path), path)
            r = subprocess.run(["bash", path], capture_output=True, text=True, cwd=ROOT)
            self.assertEqual(r.returncode, 0, "%s: %s" % (path, r.stdout + r.stderr))
            self.assertTrue(re.search(r"^ok .*(fail|refus|reject)", r.stdout, re.I | re.M),
                            "%s must show a case where the gate fails" % path)


if __name__ == "__main__":
    unittest.main()
