#!/usr/bin/env python3
"""Constraints in `planted.py check` (issue #262): a check a later migration drops is dead code too.
Run: python3 -I scripts/ci/planted/test_constraints.py
"""
import importlib.util
import os
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location("test_superseded", os.path.join(HERE, "test_superseded.py"))
superseded = importlib.util.module_from_spec(spec)
spec.loader.exec_module(superseded)

TABLE = "create table public.t (\n  id int,\n  name text not null check (length(name) < 9),\n  kind text constraint t_kind_ok check (kind <> '')\n);\n"
ALTER = "alter table public.t add constraint t_long\n  check (id > 0);\n"
UNNAMED = {"kind": "constraint", "plant": "check (length(name) < 9)", "with": "check (true)"}
NAMED = {"kind": "constraint", "plant": "check (kind <> '')", "with": "check (true)"}
ADDED = {"kind": "constraint", "plant": "check (id > 0)", "with": "check (true)"}


class Constraints(unittest.TestCase):
    def outcome(self, first, later, case):
        r = superseded.check({"1_first.sql": first, "2_later.sql": later}, case)
        return "superseded: the-case: 2_later.sql" in r.stdout, r.returncode

    def test_a_dropped_constraint_is_refused(self):
        for first, name, case in ((TABLE, "t_name_check", UNNAMED), (TABLE, "t_kind_ok", NAMED), (ALTER, "t_long", ADDED)):
            for how in ("drop constraint ", "DROP CONSTRAINT IF EXISTS "):
                with self.subTest(name=name, how=how):
                    self.assertEqual(self.outcome(first, f"alter table public.t {how}{name};\n", case), (True, 1))

    def test_another_constraint_or_table_supersedes_nothing(self):
        for later in ("alter table public.t drop constraint t_other;\n",
                      "alter table public.u drop constraint t_name_check;\n",
                      "-- alter table public.t drop constraint t_name_check;\n"):
            with self.subTest(later=later):
                self.assertEqual(self.outcome(TABLE, later, UNNAMED), (False, 0))


if __name__ == "__main__":
    unittest.main()
