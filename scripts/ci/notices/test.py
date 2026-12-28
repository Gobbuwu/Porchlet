#!/usr/bin/env python3
"""Locked test (ADR 0049) for issue #257, spec #195 US9 and D9, ADR 0059 decision 6, threat T9.
Run: python3 -I scripts/ci/locked/notices/test.py

Contract of scripts/release/make-notices.py --sbom <cyclonedx.json> --out <file> (offline, --texts none):
  - When a component is under LGPL-3.0-or-later (alone or in an AND expression), the file holds the
    full LGPL-3.0 text and the full GPL-3.0 text it refers to, each exactly once however many such
    components there are, and each such component's block says "Licence text: LGPL-3.0-or-later, at the
    end of this file".
  - Without such a component the file holds neither text and no such line.
  - A component whose licence id contains "GPL" (LGPL, GPL, AGPL) and has no stored text fails the run
    (non-zero, output names the component), so the gap cannot come back with a new dependency.
  - A component whose own licence text is not found has a "Project: https://www.npmjs.com/package/<name>"
    line (npm's SBOM carries no repository or homepage; the npm page links to both).
  - The same input gives the same bytes.
"""
import json
import os
import subprocess
import sys
import tempfile
import unittest

ROOT = subprocess.run(("git", "-C", os.path.dirname(os.path.abspath(__file__)), "rev-parse", "--show-toplevel"),
                      check=True, capture_output=True, text=True).stdout.strip()
SCRIPT = os.path.join(ROOT, "scripts", "release", "make-notices.py")
POINTER = "Licence text: LGPL-3.0-or-later, at the end of this file"
# One sentence from the start and one from the end of each text, so a stub or a cut file fails.
LGPL = ("This version of the GNU Lesser General Public License incorporates the terms and conditions of version 3",
        "permanent authorization for you to choose that version for the Library.")
GPL = ("The GNU General Public License is a free, copyleft license for software and other kinds of works.",
       "an absolute waiver of all civil liability in connection with the Program",
       "END OF TERMS AND CONDITIONS")


def component(name, lic=None, expression=None):
    c = {"type": "library", "name": name, "version": "1.0.0"}
    c["licenses"] = [{"expression": expression}] if expression else [{"license": {"id": lic}}]
    return c


def flat(text):
    return " ".join(text.split())


class Notices(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)

    def run_script(self, components, out="notices.txt"):
        sbom = os.path.join(self.dir.name, "sbom.json")
        with open(sbom, "w", encoding="utf-8") as f:
            json.dump({"components": components}, f)
        path = os.path.join(self.dir.name, out)
        r = subprocess.run([sys.executable, "-I", SCRIPT, "--sbom", sbom, "--out", path], capture_output=True, text=True)
        text = ""
        if os.path.exists(path):
            with open(path, encoding="utf-8") as f:
                text = f.read()
        return r.returncode, r.stdout + r.stderr, text

    def test_lgpl_components_get_both_texts_once(self):
        rc, out, text = self.run_script([
            component("mit-one", "MIT"),
            component("@img/libvips-a", "LGPL-3.0-or-later"),
            component("@img/libvips-b", "LGPL-3.0-or-later"),
            component("@img/win", expression="Apache-2.0 AND LGPL-3.0-or-later")])
        self.assertEqual(rc, 0, out)
        for sentence in LGPL + GPL:
            self.assertEqual(flat(text).count(sentence), 1, sentence)
        self.assertEqual(text.count(POINTER), 3)

    def test_no_lgpl_component_no_text(self):
        rc, out, text = self.run_script([component("mit-one", "MIT")])
        self.assertEqual(rc, 0, out)
        self.assertIn("mit-one", text)
        self.assertNotIn(POINTER, text)
        for sentence in LGPL + GPL:
            self.assertNotIn(sentence, flat(text))

    def test_gpl_family_licence_without_a_stored_text_fails(self):
        for lic in ("LGPL-2.1-only", "GPL-2.0-only", "AGPL-3.0-only"):
            with self.subTest(lic):
                rc, out, _ = self.run_script([component("copyleft-pkg", lic)])
                self.assertNotEqual(rc, 0, out)
                self.assertIn("copyleft-pkg", out)

    def test_missing_text_names_the_project_url(self):
        rc, out, text = self.run_script([component("plain", "MIT"), component("@scope/bare", "MIT")])
        self.assertEqual(rc, 0, out)
        for name in ("plain", "@scope/bare"):
            self.assertEqual(text.count("Project: https://www.npmjs.com/package/%s\n" % name), 1, name)

    def test_same_input_same_bytes(self):
        comps = [component("@img/libvips-a", "LGPL-3.0-or-later"), component("mit-one", "MIT")]
        first, second = self.run_script(comps, "a.txt"), self.run_script(comps, "b.txt")
        self.assertEqual((first[0], second[0]), (0, 0))
        self.assertEqual(first[2], second[2])


if __name__ == "__main__":
    unittest.main()
