#!/usr/bin/env python3
"""Locked tests for issue #55 (ADR 0049): the planted-case (mutation) job in CI.

Contract the implementation must meet:
  scripts/ci/planted/manifest.json   {"cases": [{"id", "control", "kind", "file", "plant"}]}; kind is one of
                                     policy, raise, lock, constraint; one case per control.
  scripts/ci/planted/planted.py judge --manifest M --survivors S
                                     S is a JSON list of case ids that no test caught. Exit 1 and print
                                     "SURVIVED <id>" for each; exit 0 and print nothing when S is empty;
                                     exit 2 if S names an id that is not in the manifest.
  .github/workflows/planted.yml      nightly schedule on main, and pull_request paths: supabase/migrations/**;
                                     permissions: contents: read only; no secrets.* anywhere.
Run: python3 -I scripts/ci/locked/planted/test_planted.py (moves to scripts/ci/planted/).
"""
import json
import os
import subprocess
import sys
import tempfile
import unittest

ROOT = subprocess.run(("git", "rev-parse", "--show-toplevel"), capture_output=True, text=True,
                      cwd=os.path.dirname(os.path.abspath(__file__))).stdout.strip()
PLANTED = os.path.join(ROOT, "scripts/ci/planted/planted.py")
MANIFEST = os.path.join(ROOT, "scripts/ci/planted/manifest.json")
WORKFLOW = os.path.join(ROOT, ".github/workflows/planted.yml")
KINDS = {"policy", "raise", "lock", "constraint"}


def judge(cases, survivors):
    with tempfile.TemporaryDirectory() as d:
        m, s = os.path.join(d, "m.json"), os.path.join(d, "s.json")
        json.dump({"cases": [{"id": c, "control": c, "kind": "raise", "file": "x.sql", "plant": "x"} for c in cases]}, open(m, "w"))
        json.dump(survivors, open(s, "w"))
        return subprocess.run([sys.executable, "-I", PLANTED, "judge", "--manifest", m, "--survivors", s],
                              capture_output=True, text=True)


class Judge(unittest.TestCase):
    def test_no_survivors_passes_silently(self):
        r = judge(["a", "b"], [])
        self.assertEqual((r.returncode, r.stdout), (0, ""))

    def test_a_surviving_case_fails_and_is_named(self):
        r = judge(["a", "b"], ["b"])
        self.assertEqual(r.returncode, 1)
        self.assertEqual(r.stdout.split(), ["SURVIVED", "b"])

    def test_every_survivor_is_named(self):
        r = judge(["a", "b", "c"], ["a", "c"])
        self.assertEqual((r.returncode, sorted(r.stdout.split("\n")[:-1])), (1, ["SURVIVED a", "SURVIVED c"]))

    def test_an_unknown_survivor_is_an_error_not_a_pass(self):
        self.assertEqual(judge(["a"], ["zzz"]).returncode, 2)


class Manifest(unittest.TestCase):
    def test_manifest_has_one_well_formed_case_per_control(self):
        cases = json.load(open(MANIFEST))["cases"]
        self.assertGreater(len(cases), 0)
        ids = [c["id"] for c in cases]
        controls = [c["control"] for c in cases]
        self.assertEqual(len(set(ids)), len(ids), "case ids are unique")
        self.assertEqual(len(set(controls)), len(controls), "one case per control")
        for c in cases:
            self.assertLessEqual({"id", "control", "kind", "file", "plant"}, set(c))
            self.assertIn(c["kind"], KINDS)
            self.assertTrue(os.path.isfile(os.path.join(ROOT, c["file"])), c["file"])


class Workflow(unittest.TestCase):
    def setUp(self):
        self.text = open(WORKFLOW).read()

    def test_runs_nightly_and_on_migration_prs(self):
        self.assertRegex(self.text, r"schedule:\s*\n\s*- cron:")
        self.assertRegex(self.text, r"pull_request:[\s\S]*?paths:[\s\S]*?supabase/migrations/\*\*")

    def test_least_privilege_and_no_secrets(self):
        self.assertNotIn("secrets.", self.text)
        self.assertRegex(self.text, r"permissions:\s*\n\s+contents: read")
        self.assertNotRegex(self.text, r"(?m)^\s+[a-z-]+: (write|admin)\s*$", "no write permission")


if __name__ == "__main__":
    unittest.main()
