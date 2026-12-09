#!/usr/bin/env python3
"""Locked test (ADR 0049) for issue #198 AC1, spec #195 US9 and D9, ADR 0059 decision 6, threat T9.
Run: python3 -I scripts/ci/locked/licences/test.py

Contract of scripts/ci/licences/check.py --sbom <cyclonedx.json> --exceptions <file>:
  - exit 0 when every component's licence is allowed, non-zero otherwise; the output names every
    offending component (by its `name`, scoped names included) and, for a bad exceptions line, the
    package named on that line.
  - Allowed: every licence id of the component is MIT, ISC, BSD-2-Clause, BSD-3-Clause, Apache-2.0,
    0BSD or BlueOak-1.0.0. `licenses` is read as npm writes it: [{"license": {"id": ...}}] or
    [{"expression": "A AND B"}]. An expression is allowed only when every id in it is allowed.
    A component with no licence is not allowed.
  - Exceptions file: one `<package-name> <reason...>` per line; blank lines and lines starting with
    `#` are ignored. A listed package passes whatever its licence. A line with a package name and no
    reason fails the run (non-zero, output names the package), even if the package would pass anyway.
  - OR expressions are not tested (unspecified).
"""
import json
import os
import subprocess
import sys
import tempfile
import unittest

ROOT = subprocess.run(("git", "-C", os.path.dirname(os.path.abspath(__file__)), "rev-parse", "--show-toplevel"),
                      check=True, capture_output=True, text=True).stdout.strip()
CHECK = os.path.join(ROOT, "scripts", "ci", "licences", "check.py")


def component(name, lic=None, expression=None, version="1.0.0"):
    c = {"type": "library", "name": name, "version": version, "purl": "pkg:npm/%s@%s" % (name.replace("@", "%40"), version)}
    if lic is not None:
        c["licenses"] = [{"license": {"id": lic}}]
    if expression is not None:
        c["licenses"] = [{"expression": expression}]
    return c


class LicenceCheck(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)

    def run_check(self, components, exceptions=""):
        sbom = os.path.join(self.dir.name, "sbom.json")
        exc = os.path.join(self.dir.name, "exceptions.txt")
        with open(sbom, "w") as f:
            json.dump({"bomFormat": "CycloneDX", "specVersion": "1.5", "version": 1, "components": components}, f)
        with open(exc, "w") as f:
            f.write(exceptions)
        p = subprocess.run((sys.executable, "-I", CHECK, "--sbom", sbom, "--exceptions", exc),
                           capture_output=True, text=True)
        return p.returncode, p.stdout + p.stderr

    def test_script_exists(self):
        self.assertTrue(os.path.isfile(CHECK), "scripts/ci/licences/check.py does not exist")

    def test_gpl_component_fails_and_is_named(self):
        rc, out = self.run_check([component("copyleft-lib", "GPL-3.0-only"), component("fine", "MIT")])
        self.assertNotEqual(rc, 0, out)
        self.assertIn("copyleft-lib", out)
        self.assertNotIn("fine", out)

    def test_allowlisted_licences_pass(self):
        comps = [component("a-mit", "MIT"), component("a-isc", "ISC"), component("a-apache", "Apache-2.0"),
                 component("a-bsd3", "BSD-3-Clause"), component("a-bsd2", "BSD-2-Clause"),
                 component("a-0bsd", "0BSD"), component("a-blue", "BlueOak-1.0.0"),
                 component("@scope/both", expression="MIT AND ISC")]
        rc, out = self.run_check(comps)
        self.assertEqual(rc, 0, out)

    def test_expression_with_a_disallowed_part_fails(self):
        rc, out = self.run_check([component("mixed", expression="Apache-2.0 AND LGPL-3.0-or-later")])
        self.assertNotEqual(rc, 0, out)
        self.assertIn("mixed", out)

    def test_expression_passes_when_the_package_is_excepted_with_a_reason(self):
        rc, out = self.run_check([component("mixed", expression="Apache-2.0 AND LGPL-3.0-or-later")],
                                 "# sharp's libvips binaries\nmixed LGPL native binary, dynamic link, see review packet\n")
        self.assertEqual(rc, 0, out)

    def test_scoped_package_exception(self):
        rc, out = self.run_check([component("@img/sharp-libvips-linux-x64", "LGPL-3.0-or-later")],
                                 "@img/sharp-libvips-linux-x64 LGPL, lawyer question 1\n")
        self.assertEqual(rc, 0, out)

    def test_exception_does_not_cover_other_packages(self):
        rc, out = self.run_check([component("excepted", "GPL-3.0-only"), component("other", "GPL-3.0-only")],
                                 "excepted has a reason\n")
        self.assertNotEqual(rc, 0, out)
        self.assertIn("other", out)

    def test_exception_with_empty_reason_fails(self):
        for line in ("excepted\n", "excepted   \n", "excepted\t\n"):
            with self.subTest(line=line):
                rc, out = self.run_check([component("excepted", "GPL-3.0-only")], line)
                self.assertNotEqual(rc, 0, out)
                self.assertIn("excepted", out)

    def test_empty_reason_fails_even_for_an_allowed_package(self):
        rc, out = self.run_check([component("fine", "MIT"), component("excepted", "GPL-3.0-only")],
                                 "excepted has a reason\nfine\n")
        self.assertNotEqual(rc, 0, out)
        self.assertIn("fine", out)

    def test_comments_and_blank_lines_are_ignored(self):
        rc, out = self.run_check([component("fine", "MIT")], "\n# a comment\n   \n")
        self.assertEqual(rc, 0, out)

    def test_component_without_licence_fails(self):
        rc, out = self.run_check([component("nolicence")])
        self.assertNotEqual(rc, 0, out)
        self.assertIn("nolicence", out)

    def test_every_offender_is_named(self):
        rc, out = self.run_check([component("bad-one", "GPL-3.0-only"), component("bad-two", "AGPL-3.0-only"),
                                  component("none-here")])
        self.assertNotEqual(rc, 0, out)
        for name in ("bad-one", "bad-two", "none-here"):
            self.assertIn(name, out)


if __name__ == "__main__":
    unittest.main()
