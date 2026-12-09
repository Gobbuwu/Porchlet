#!/usr/bin/env python3
"""Locked test (ADR 0049) for issue #199 AC1, spec #195 US7 and D8, ADR 0060 decision 3.
Run: python3 -I scripts/ci/locked/settings-doc/test.py

Contract of scripts/ci/settings-doc/check.py --root <dir>:
  - It scans <dir>/src (.ts and .tsx, recursively) for env vars read as `process.env.NAME` and, for
    the env helper pattern of this app (a function taking `env: Env` and reading `env.NAME`, as in
    src/lib/visitor-ip.ts and src/lib/setup/index.ts), as `env.NAME`. NAME is UPPER_SNAKE_CASE.
  - Each must appear in <dir>/docs/settings.md as the first cell of a table row (`| `NAME` | ...`) and
    in <dir>/.env.example as `NAME=` or, for optional vars, commented as `# NAME=`.
  - Exit 0 when complete; otherwise non-zero and the output names every missing variable.
  - Ignored (framework variables, never required): NODE_ENV, NEXT_RUNTIME. Other names are not
    ignored; code outside src/ (scripts/, e2e/) is not scanned.
"""
import os
import subprocess
import sys
import tempfile
import unittest

ROOT = subprocess.run(("git", "-C", os.path.dirname(os.path.abspath(__file__)), "rev-parse", "--show-toplevel"),
                      check=True, capture_output=True, text=True).stdout.strip()
CHECK = os.path.join(ROOT, "scripts", "ci", "settings-doc", "check.py")

DIRECT = "export const key = () => process.env.DIRECT_VAR;\nexport const mode = process.env.NODE_ENV;\n"
HELPER = (
    "type Env = Record<string, string | undefined>;\n"
    "export function hops(env: Env = process.env) {\n  return env.HELPER_VAR;\n}\n"
)
TSX = "export default function P() { return <p>{process.env.TSX_VAR}</p>; }\nconst r = process.env.NEXT_RUNTIME;\n"
ALL = ("DIRECT_VAR", "HELPER_VAR", "TSX_VAR")


def settings_md(names):
    rows = "".join("| `%s` | yes | src | what it does | any |\n" % n for n in names)
    return "# Settings\n\n| Name | Required | Where read | Meaning | Allowed values |\n|---|---|---|---|---|\n" + rows


def env_example(names, commented=()):
    return "# Porchlet environment variables.\n" + "".join(
        ("# %s=\n" if n in commented else "%s=\n") % n for n in names)


class SettingsDocCheck(unittest.TestCase):
    def setUp(self):
        self.d = tempfile.TemporaryDirectory()
        self.addCleanup(self.d.cleanup)

    def write(self, rel, text):
        p = os.path.join(self.d.name, rel)
        os.makedirs(os.path.dirname(p), exist_ok=True)
        with open(p, "w") as f:
            f.write(text)

    def tree(self, doc=ALL, example=ALL, commented=("HELPER_VAR",)):
        self.write("src/lib/direct.ts", DIRECT)
        self.write("src/lib/setup/index.ts", HELPER)
        self.write("src/app/page.tsx", TSX)
        self.write("scripts/tool.ts", "console.log(process.env.SCRIPT_ONLY_VAR);\n")
        self.write("docs/settings.md", settings_md(doc))
        self.write(".env.example", env_example(example, commented))

    def run_check(self):
        p = subprocess.run((sys.executable, "-I", CHECK, "--root", self.d.name), capture_output=True, text=True)
        return p.returncode, p.stdout + p.stderr

    def test_script_exists(self):
        self.assertTrue(os.path.isfile(CHECK), "scripts/ci/settings-doc/check.py does not exist")

    def test_complete_fixture_passes(self):
        self.tree()
        rc, out = self.run_check()
        self.assertEqual(rc, 0, out)

    def test_direct_var_missing_from_settings_md_fails_naming_it(self):
        self.tree(doc=("HELPER_VAR", "TSX_VAR"))
        rc, out = self.run_check()
        self.assertNotEqual(rc, 0, out)
        self.assertIn("DIRECT_VAR", out)
        self.assertNotIn("HELPER_VAR", out)

    def test_direct_var_missing_from_env_example_fails_naming_it(self):
        self.tree(example=("HELPER_VAR", "TSX_VAR"))
        rc, out = self.run_check()
        self.assertNotEqual(rc, 0, out)
        self.assertIn("DIRECT_VAR", out)

    def test_env_helper_var_missing_from_settings_md_fails_naming_it(self):
        self.tree(doc=("DIRECT_VAR", "TSX_VAR"))
        rc, out = self.run_check()
        self.assertNotEqual(rc, 0, out)
        self.assertIn("HELPER_VAR", out)

    def test_env_helper_var_missing_from_env_example_fails_naming_it(self):
        self.tree(example=("DIRECT_VAR", "TSX_VAR"))
        rc, out = self.run_check()
        self.assertNotEqual(rc, 0, out)
        self.assertIn("HELPER_VAR", out)

    def test_var_read_in_a_tsx_file_is_found(self):
        self.tree(doc=("DIRECT_VAR", "HELPER_VAR"))
        rc, out = self.run_check()
        self.assertNotEqual(rc, 0, out)
        self.assertIn("TSX_VAR", out)

    def test_every_missing_var_is_named(self):
        self.tree(doc=(), example=())
        rc, out = self.run_check()
        self.assertNotEqual(rc, 0, out)
        for name in ALL:
            self.assertIn(name, out)

    def test_commented_optional_var_in_env_example_counts(self):
        self.tree(commented=ALL)
        rc, out = self.run_check()
        self.assertEqual(rc, 0, out)

    def test_framework_vars_and_vars_outside_src_are_not_required(self):
        # NODE_ENV, NEXT_RUNTIME and SCRIPT_ONLY_VAR are read in the fixture but listed nowhere.
        self.tree()
        rc, out = self.run_check()
        self.assertEqual(rc, 0, out)
        for name in ("NODE_ENV", "NEXT_RUNTIME", "SCRIPT_ONLY_VAR"):
            self.assertNotIn(name, out)


if __name__ == "__main__":
    unittest.main()
