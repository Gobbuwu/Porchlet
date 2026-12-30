#!/usr/bin/env python3
"""Self-tests for the page weight limits and the no-style-attribute lint rule (issue #300, spec
#299 D18, T4, V2; ADR 0073 decisions 6 and 7).

  python3 -I scripts/ci/page-weight/check.py --app src/app --measure DIR

DIR holds what a browser loaded on each page's first load of a production build:
measurement.json = {"pages": [{"route": "/w/[wid]", "path": "/w/1f0c", "name": "owner",
"files": [{"url": "/_next/static/a.js", "type": "script", "file": "bodies/0"}]}]}, where `type`
is script, stylesheet, font or image and `file` is the decoded body, relative to DIR.

The check, not the collector, decides what counts and how, so it can be tested without a browser.
"""
import json
import os
import shutil
import subprocess
import tempfile
import unittest


def repo_root():
    # The file moves from scripts/ci/locked/ to scripts/ci/ byte for byte, so no fixed depth.
    d = os.path.dirname(os.path.abspath(__file__))
    while not os.path.exists(os.path.join(d, "package.json")):
        d = os.path.dirname(d)
    return d


ROOT = repo_root()
CHECK = os.path.join(ROOT, "scripts", "ci", "page-weight", "check.py")
KB = 1000
JS, CSS, FONTS, PICTURES = 165 * KB, 15 * KB, 80 * KB, 60 * KB
# Random bytes don't compress, so their gzip size is their size give or take a few dozen bytes.
MARGIN = 2 * KB


def script(url, size=1000, body=None):
    return ("script", url, os.urandom(size) if body is None else body)


def css(url, size=100, body=None):
    return ("stylesheet", url, os.urandom(size) if body is None else body)


def font(url, size):
    return ("font", url, os.urandom(size))


def image(url, size):
    return ("image", url, os.urandom(size))


def page(route, *files, path=None, name="visitor"):
    return {"route": route, "path": path or route, "name": name, "files": list(files)}


class PageWeight(unittest.TestCase):
    def run_check(self, pages, routes=("page.tsx",)):
        d = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, d)
        for r in routes:
            p = os.path.join(d, "app", r)
            os.makedirs(os.path.dirname(p), exist_ok=True)
            open(p, "w").close()
        os.makedirs(os.path.join(d, "out", "bodies"))
        n = 0
        entries = []
        for pg in pages:
            files = []
            for kind, url, body in pg["files"]:
                with open(os.path.join(d, "out", "bodies", str(n)), "wb") as f:
                    f.write(body)
                files.append({"url": url, "type": kind, "file": "bodies/%d" % n})
                n += 1
            entries.append(dict(pg, files=files))
        with open(os.path.join(d, "out", "measurement.json"), "w") as f:
            json.dump({"pages": entries}, f)
        r = subprocess.run(["python3", "-I", CHECK, "--app", os.path.join(d, "app"), "--measure", os.path.join(d, "out")],
                           capture_output=True, text=True)
        return r.returncode, r.stdout + r.stderr

    def passes(self, pages, **kw):
        rc, out = self.run_check(pages, **kw)
        self.assertEqual(rc, 0, out)
        return out

    def fails(self, pages, *expected, **kw):
        rc, out = self.run_check(pages, **kw)
        self.assertEqual(rc, 1, out)
        for text in expected:
            self.assertIn(text, out)
        return out

    def test_javascript_over_165_kb_fails_and_names_page_and_file(self):
        self.passes([page("/", script("/_next/static/a.js", JS - MARGIN))])
        self.fails([page("/", script("/_next/static/big.js", JS + MARGIN))],
                   "/", "JavaScript", "/_next/static/big.js", "165", "Fix:")

    def test_css_over_15_kb_fails(self):
        self.passes([page("/", script("/a.js"), css("/a.css", CSS - MARGIN))])
        self.fails([page("/", script("/a.js"), css("/_next/static/big.css", CSS + MARGIN))],
                   "CSS", "/_next/static/big.css", "15", "Fix:")

    def test_fonts_over_80_kb_as_served_fail(self):
        self.passes([page("/", script("/a.js"), font("/a.woff2", FONTS))])
        self.fails([page("/", script("/a.js"), font("/_next/static/big.woff2", FONTS + 1))],
                   "fonts", "/_next/static/big.woff2", "80", "Fix:")

    def test_scene_pictures_over_60_kb_fail(self):
        self.passes([page("/", script("/a.js"), image("/on.webp", PICTURES))])
        self.fails([page("/", script("/a.js"), image("/_next/static/on.webp", PICTURES + 1))],
                   "scene pictures", "/_next/static/on.webp", "60", "Fix:")

    def test_a_clients_files_and_the_favicon_are_not_scene_pictures(self):
        self.passes([page("/", script("/a.js"), image("/files/5b2e?small=1", 4000 * KB),
                          image("/favicon.ico", PICTURES + 1), image("/on.webp", 1000))])
        self.fails([page("/", script("/a.js"), image("/scene/files.webp", PICTURES + 1))], "/scene/files.webp")

    def test_scripts_and_styles_count_gzipped(self):
        # 1 MB of one letter is about 1 KB gzipped.
        self.passes([page("/", script("/a.js", body=b"a" * 1000 * KB), css("/a.css", body=b"b" * 1000 * KB))])
        self.fails([page("/", script("/a.js", JS + MARGIN))], "JavaScript")

    def test_files_of_one_kind_are_added_up(self):
        self.fails([page("/", script("/one.js", 100 * KB), script("/two.js", 100 * KB))], "/one.js", "/two.js")
        self.fails([page("/", script("/a.js"), font("/one.woff2", 41 * KB), font("/two.woff2", 41 * KB))],
                   "/one.woff2", "/two.woff2")

    def test_a_file_loaded_twice_on_a_page_counts_once(self):
        f = font("/a.woff2", 50 * KB)
        self.passes([page("/", script("/a.js"), f, f)])
        self.fails([page("/", script("/a.js"), f, font("/b.woff2", 50 * KB))], "fonts")

    def test_each_page_is_judged_on_its_own(self):
        shared = script("/shared.js", 100 * KB)
        routes = ("page.tsx", "login/page.tsx")
        self.passes([page("/", shared), page("/login", shared)], routes=routes)
        out = self.fails([page("/", shared), page("/login", shared, script("/login.js", 100 * KB))],
                         "/login.js", routes=routes)
        self.assertNotIn("FAIL /:", out)
        self.assertIn("FAIL /login", out)

    def test_every_page_of_the_app_must_be_measured(self):
        routes = ("page.tsx", "(auth)/login/page.tsx", "w/[wid]/p/[pid]/page.tsx", "files/route.ts")
        a = script("/a.js")
        both = [page("/", a), page("/login", a)]
        self.passes(both + [page("/w/[wid]/p/[pid]", a, path="/w/1f/p/2a", name="owner")], routes=routes)
        self.fails(both, "/w/[wid]/p/[pid]", "not measured", routes=routes)

    def test_a_redirected_visit_does_not_count_as_the_page(self):
        a = script("/a.js")
        routes = ("page.tsx", "w/[wid]/page.tsx")
        self.passes([page("/", a), page("/w/[wid]", a, path="/w/1f0c")], routes=routes)
        self.fails([page("/", a), page("/w/[wid]", a, path="/login")], "/w/[wid]", "/login", routes=routes)

    def test_a_page_with_no_script_means_the_measurement_is_broken(self):
        self.passes([page("/", script("/a.js"))])
        self.fails([page("/", css("/a.css"))], "no JavaScript")
        self.fails([], "not measured")

    def test_the_sizes_of_every_page_are_printed(self):
        # gzip adds about 50 bytes to random ones, so the script starts that much under 150 KB.
        out = self.passes([page("/", script("/a.js", 150 * KB - 50), css("/a.css", 10 * KB),
                                font("/a.woff2", 59 * KB), image("/on.webp", 33 * KB), name="client")])
        line = next((line for line in out.splitlines() if line.startswith("| / |")), None)
        self.assertIsNotNone(line, out)
        self.assertEqual([c.strip() for c in line.strip("|").split("|")],
                         ["/", "client", "150.0", "10.0", "59.0", "33.0"])


class NoStyleAttribute(unittest.TestCase):
    """The security policy (ADR 0014) makes the browser drop a style attribute without an error."""

    def lint(self, source, name="src/app/probe.tsx"):
        r = subprocess.run(["npx", "--no-install", "eslint", "--stdin", "--stdin-filename", name, "--format", "json"],
                           input=source, capture_output=True, text=True, cwd=ROOT)
        self.assertIn(r.returncode, (0, 1), r.stderr)
        return [m["message"] for m in json.loads(r.stdout)[0]["messages"]]

    def assert_refused(self, source, name="src/app/probe.tsx"):
        messages = self.lint(source, name)
        self.assertTrue(any("style attribute" in m and "globals.css" in m for m in messages), messages)

    def test_an_object_style_is_refused(self):
        self.assert_refused("export default function P() {\n  return <div style={{ color: \"red\" }} />;\n}\n")

    def test_a_string_or_passed_down_style_is_refused(self):
        self.assert_refused("export function P() {\n  return <p style=\"color: red\">x</p>;\n}\n")
        self.assert_refused("export function P({ s }: { s: object }) {\n  return <p style={s} />;\n}\n",
                            "src/components/probe.tsx")

    def test_a_style_on_a_component_is_refused(self):
        self.assert_refused("import Link from \"next/link\";\nexport function P() {\n"
                            "  return <Link href=\"/\" style={{ margin: 0 }}>x</Link>;\n}\n",
                            "src/app/w/[wid]/probe.tsx")

    def test_only_the_style_attribute_is_refused(self):
        allowed = ("export function P({ style }: { style: string }) {\n"
                   "  return <p className={style} data-style={style} />;\n}\n")
        self.assertEqual(self.lint(allowed), [])
        self.assert_refused("export function P() {\n  return <p className=\"a\" style={{}} />;\n}\n")


if __name__ == "__main__":
    unittest.main()
