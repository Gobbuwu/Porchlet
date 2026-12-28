#!/usr/bin/env python3
"""Locked tests for issue #262 (spec #260 D2, ADR 0049): a planted case must change live code.

28 of 41 cases planted into a function or policy that a later migration had replaced, so nothing
they changed ever ran, and all 28 "survived" every night. Contract:
  planted.py check   exits non-zero and prints "superseded: <case id>: <later migration>" for each case
                     whose plant sits in a function or policy that a later migration (or a later
                     statement of the same file) creates again, alters or drops. Comments don't count.
  planted.py list --manifest M --shard I/N
                     prints the case ids of shard I (1 to N), one per line; the shards split the
                     manifest: every case in exactly one of them.
  manifest.json      has cases for the controls newer than its first version (ids hold the name).
  ci.yml             runs `planted.py check`, so a migration that replaces a planted definition fails
                     its own pull request, not a later nightly run.
  planted-alert.yml  runs after a finished "Planted cases" run, and may write issues and nothing else.
Run: python3 -I scripts/ci/locked/planted/test_superseded.py (moves to scripts/ci/planted/).
"""
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import unittest

ROOT = subprocess.run(("git", "rev-parse", "--show-toplevel"), capture_output=True, text=True,
                      cwd=os.path.dirname(os.path.abspath(__file__))).stdout.strip()
PLANTED = os.path.join(ROOT, "scripts/ci/planted/planted.py")
MANIFEST = os.path.join(ROOT, "scripts/ci/planted/manifest.json")

FN = """create {how}function public.f(p uuid) returns void
language plpgsql
as $$
begin
  if p is null then
    raise exception 'no_p';
  end if;
end;
$$;
"""
POLICY = "create policy t_read on public.t\n  for select to authenticated\n  using (owner = 1);\n"
FN_CASE = {"kind": "raise", "plant": "raise exception 'no_p';", "with": "null;"}
POLICY_CASE = {"kind": "policy", "plant": "using (owner = 1)", "with": "using (true)"}


def check(migrations, case, file="1_first.sql"):
    """Runs `check` in a throwaway repository with these migrations and this one case."""
    with tempfile.TemporaryDirectory() as d:
        subprocess.run(("git", "init", "-q", d), check=True)
        os.makedirs(os.path.join(d, "supabase/migrations"))
        os.makedirs(os.path.join(d, "scripts/ci/planted"))
        for path in os.listdir(os.path.dirname(PLANTED)):
            if path.endswith(".py"):
                shutil.copy(os.path.join(os.path.dirname(PLANTED), path), os.path.join(d, "scripts/ci/planted"))
        for name, text in migrations.items():
            with open(os.path.join(d, "supabase/migrations", name), "w") as f:
                f.write(text)
        manifest = os.path.join(d, "m.json")
        with open(manifest, "w") as f:
            json.dump({"cases": [{"id": "the-case", "control": "the-case", "file": f"supabase/migrations/{file}", **case}]}, f)
        return subprocess.run([sys.executable, "-I", os.path.join(d, "scripts/ci/planted/planted.py"), "check", "--manifest", manifest],
                              capture_output=True, text=True)


class Superseded(unittest.TestCase):
    def refused(self, migrations, case, later="2_later.sql"):
        r = check(migrations, case)
        self.assertNotEqual(r.returncode, 0, r.stdout + r.stderr)
        self.assertRegex(r.stdout + r.stderr, rf"superseded: the-case: {re.escape(later)}")

    def accepted(self, migrations, case, file="1_first.sql"):
        r = check(migrations, case, file)
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)

    def test_the_only_definition_is_live(self):
        self.accepted({"1_first.sql": FN.format(how="")}, FN_CASE)
        self.accepted({"1_first.sql": POLICY}, POLICY_CASE)

    def test_the_last_definition_is_live(self):
        self.accepted({"1_first.sql": FN.format(how=""), "2_later.sql": FN.format(how="or replace ")}, FN_CASE, "2_later.sql")

    def test_a_replaced_function_is_refused(self):
        self.refused({"1_first.sql": FN.format(how=""), "2_later.sql": FN.format(how="or replace ")}, FN_CASE)

    def test_a_replaced_function_in_capitals_or_quotes_is_refused(self):
        again = FN.format(how="or replace ").replace("create or replace function public.f", 'CREATE OR REPLACE\n  FUNCTION "public"."f"')
        self.refused({"1_first.sql": FN.format(how=""), "2_later.sql": again}, FN_CASE)

    def test_a_dropped_function_is_refused(self):
        self.refused({"1_first.sql": FN.format(how=""), "2_later.sql": "drop function if exists public.f(uuid);\n"}, FN_CASE)

    def test_a_policy_altered_replaced_or_dropped_later_is_refused(self):
        for later in ("alter policy t_read on public.t\n  using (owner = 2);\n",
                      "drop policy t_read on public.t;\n" + POLICY,
                      "drop policy if exists t_read on public.t;\n"):
            with self.subTest(later=later):
                self.refused({"1_first.sql": POLICY, "2_later.sql": later}, POLICY_CASE)

    def test_another_function_or_policy_or_a_comment_supersedes_nothing(self):
        for later in (FN.format(how="").replace("public.f(", "public.f_two("),
                      FN.format(how="").replace("public.f(", "private.f("),
                      "-- create or replace function public.f(p uuid) was considered\n",
                      "grant execute on function public.f(uuid) to authenticated;\n"):
            with self.subTest(later=later):
                self.accepted({"1_first.sql": FN.format(how=""), "2_later.sql": later}, FN_CASE)
        self.accepted({"1_first.sql": POLICY, "2_later.sql": "alter policy t_read on public.other using (true);\n"}, POLICY_CASE)

    def test_every_case_in_the_real_manifest_is_live(self):
        r = subprocess.run([sys.executable, "-I", PLANTED, "check", "--manifest", MANIFEST], capture_output=True, text=True)
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)


class Shards(unittest.TestCase):
    def ids(self, shard):
        r = subprocess.run([sys.executable, "-I", PLANTED, "list", "--manifest", MANIFEST, "--shard", shard], capture_output=True, text=True)
        self.assertEqual(r.returncode, 0, r.stderr)
        return r.stdout.split()

    def test_shards_split_the_manifest(self):
        every = sorted(c["id"] for c in json.load(open(MANIFEST))["cases"])
        for n in (1, 3, 5):
            with self.subTest(n=n):
                self.assertEqual(sorted(i for s in range(1, n + 1) for i in self.ids(f"{s}/{n}")), every)

    def test_a_shard_outside_the_range_is_an_error(self):
        for shard in ("0/3", "4/3", "x"):
            with self.subTest(shard=shard):
                r = subprocess.run([sys.executable, "-I", PLANTED, "list", "--manifest", MANIFEST, "--shard", shard], capture_output=True, text=True)
                self.assertNotEqual(r.returncode, 0)
                self.assertIn("shard", r.stderr)


class Coverage(unittest.TestCase):
    def test_the_manifest_covers_the_newer_controls(self):
        ids = [c["id"] for c in json.load(open(MANIFEST))["cases"]]
        for control in ("aal2", "mfa-ok", "resend-invitation", "set-approval", "delete-account", "setup-claim-admin", "setup-store-key-hash"):
            with self.subTest(control=control):
                self.assertTrue([i for i in ids if control in i], f"no case for {control}")


class Workflows(unittest.TestCase):
    def test_ci_checks_the_manifest_on_every_pull_request(self):
        text = open(os.path.join(ROOT, ".github/workflows/ci.yml")).read()
        self.assertRegex(text, r"python3 -I scripts/ci/planted/planted\.py check --manifest scripts/ci/planted/manifest\.json")

    def test_a_red_nightly_run_opens_an_issue_with_no_other_right(self):
        path = os.path.join(ROOT, ".github/workflows/planted-alert.yml")
        self.assertTrue(os.path.isfile(path), "planted-alert.yml does not exist")
        text = open(path).read()
        self.assertRegex(text, r"workflow_run:\s*\n\s+workflows: \[\"Planted cases\"\]")
        self.assertEqual(re.findall(r"(?m)^\s+([a-z-]+): write\s*$", text), ["issues"])
        self.assertNotIn("actions/checkout", text)
        self.assertNotIn("secrets.", text)


if __name__ == "__main__":
    unittest.main()
