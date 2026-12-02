#!/usr/bin/env python3
"""Tests for the migration gate (issue #56, bug class 9). Run: python3 -I scripts/ci/migration-gate/test.py

Two parts: the data-change check on SQL text (edge cases written by hand, and the real migrations
on main, whose expected findings were listed by hand from a grep, not from the gate's output), and
the git checks in a temporary repository (an edited, deleted or renamed migration, a new one out of
order or badly named, an unmarked data change in a new migration).
"""
import os
import subprocess
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
GATE = os.path.join(HERE, "gate.py")
ROOT = os.path.dirname(os.path.dirname(os.path.dirname(HERE)))
MIGRATIONS = os.path.join(ROOT, "supabase", "migrations")
sys.path.insert(0, HERE)

ADRS = {"0044"}

# (SQL, expected [(kind, detail)]) for the data-change check. Unqualified names mean public.
CASES = [
    # Statements that change rows of a table this file didn't create.
    ("update public.t set a = 1;", [("data-change", "update public.t")]),
    ("UPDATE ONLY T SET A = 1;", [("data-change", "update public.t")]),
    ('update "Odd"."T" set a = 1;', [("data-change", "update Odd.T")]),
    ("delete from private.x where true;", [("data-change", "delete private.x")]),
    ("delete from only t;", [("data-change", "delete public.t")]),
    ("truncate table a, private.b cascade;", [("data-change", "truncate public.a, private.b")]),
    ("truncate a;", [("data-change", "truncate public.a")]),
    ("merge into t using s on t.id = s.id when matched then update set a = 1 "
     "when not matched then insert values (s.id);", [("data-change", "merge public.t")]),
    ("insert into t values (1) on conflict (id) do update set a = 1;",
     [("data-change", "insert public.t")]),
    # Inserts too: triggers on an existing table can change other rows.
    ("insert into storage.buckets (id, name) values ('x', 'x');", [("data-change", "insert storage.buckets")]),
    ("insert into t values (1) on conflict do nothing;", [("data-change", "insert public.t")]),
    ("with d as (delete from t returning *) select * from d;", [("data-change", "delete public.t")]),
    ("with x as (select 1) update t set a = 1;", [("data-change", "update public.t")]),
    ("drop table public.t;", [("data-change", "drop table public.t")]),
    ("drop table if exists a, b;", [("data-change", "drop table public.a, public.b")]),
    ("drop function public.f() cascade;", [("data-change", "drop cascade")]),
    ("drop schema s cascade;", [("data-change", "drop cascade")]),
    ("drop extension pg_cron;", [("data-change", "drop extension")]),
    ("drop owned by someone;", [("data-change", "drop owned")]),
    ("alter table t drop column a;", [("data-change", "drop column public.t")]),
    ("alter table t drop a;", [("data-change", "drop column public.t")]),
    ("alter table if exists only t drop column if exists a;", [("data-change", "drop column public.t")]),
    ("alter table t add column b int, drop column a;", [("data-change", "drop column public.t")]),
    ("alter table t alter column a type bigint;", [("data-change", "column type public.t")]),
    ("alter table t alter a set data type text using a::text;", [("data-change", "column type public.t")]),
    ("alter table t alter column g set expression as (a + 1);",
     [("data-change", "column expression public.t")]),
    ("alter type public.kind rename value 'a' to 'b';", [("data-change", "enum rename")]),
    ("alter sequence public.s restart with 1;", [("data-change", "sequence restart")]),
    # Code run at migration time: the gate can't see what it changes.
    ("select cron.schedule('j', '17 * * * *', 'select 1');", [("data-change", "runs code: select")]),
    ("select public.cleanup();", [("data-change", "runs code: select")]),
    ("call public.p();", [("data-change", "runs code: call")]),
    ("with x as (select public.f()) select 1;", [("data-change", "runs code: select")]),
    ("explain analyze delete from t;", [("data-change", "not checked: explain")]),
    ("copy t from stdin;", [("data-change", "not checked: copy")]),
    ("execute stmt;", [("data-change", "not checked: execute")]),
    ("select set_config('search_path', '', false);", []),
    ("select pg_catalog.set_config('search_path', '', false);", []),
    # DO blocks are run, so their statements are checked.
    ("do $$ begin update t set a = 1; end $$;", [("data-change", "update public.t")]),
    ("do $$ begin if true then delete from t; end if; end $$;", [("data-change", "delete public.t")]),
    ("do language plpgsql $x$ begin delete from t; end $x$;", [("data-change", "delete public.t")]),
    ("do 'begin truncate t; end';", [("data-change", "truncate public.t")]),
    ("do $$ begin execute 'update t set a = 1'; end $$;", [("data-change", "runs code: execute")]),
    ("do $$ begin perform public.f(); end $$;", [("data-change", "runs code: perform")]),
    ("do $$ begin call public.p(); end $$;", [("data-change", "runs code: call")]),
    ("do $$ declare v int; begin v := private.f(); end $$;", [("data-change", "runs code: private.f")]),
    ("do $$ begin if not exists (select 1 from pg_catalog.pg_class where relname = 'x') then "
     "create table public.x (a int); end if; end $$;", []),
    ("do $$ declare r record; begin for r in select 1 loop null; end loop; end $$;", []),
    # Inserts into a table this file created (by the same schema-qualified name, at top level, not
    # temp, not "if not exists", no trigger or rule on it yet) are the only exemption.
    ("create table public.n (a int);\ninsert into public.n values (1) on conflict do nothing;\n"
     "insert into public.n select 1;", []),
    ("create table public.n (id int primary key);\nupdate public.n set id = 1;\ndelete from public.n;\n"
     "truncate public.n cascade;\nalter table public.n drop column id;\ndrop table public.n;",
     [("data-change", "update public.n"), ("data-change", "delete public.n"),
      ("data-change", "truncate public.n"), ("data-change", "drop column public.n"),
      ("data-change", "drop table public.n")]),
    ("create table public.n (a int);\ninsert into n values (1);", [("data-change", "insert public.n")]),
    ("create temp table tmp (a int);\ninsert into tmp values (1);", [("data-change", "insert public.tmp")]),
    ("create temp table workspaces (a int);\ninsert into public.workspaces values (1);",
     [("data-change", "insert public.workspaces")]),
    ("set search_path = private;\ncreate table sessions (a int);\ninsert into sessions values (1);",
     [("data-change", "insert public.sessions")]),
    ("create table if not exists public.n (a int);\ninsert into public.n values (1);",
     [("data-change", "insert public.n")]),
    ("do $$ begin if not exists (select 1 from pg_catalog.pg_class where relname = 's') then "
     "create table public.s (a int); end if; end $$;\ninsert into public.s values (1);",
     [("data-change", "insert public.s")]),
    ("create table public.n (a int);\ncreate trigger tr after insert on public.n for each row "
     "execute function private.f();\ninsert into public.n values (1);", [("data-change", "insert public.n")]),
    ("create table public.n (a int);\ninsert into public.n select private.purge_all();",
     [("data-change", "runs code: private.purge_all")]),
    ("create table public.n2 (a int);\nupdate public.other set a = 1;",
     [("data-change", "update public.other")]),
    ("do $$ begin update public.n set a = 1; end $$;\ncreate table public.n (a int);",
     [("data-change", "update public.n")]),
    # Words that look like data changes but aren't.
    ("create function public.f() returns void language plpgsql as $$ begin update t set a = 1; "
     "delete from t; truncate t; end $$;", []),
    ("create function public.f() returns void language sql as 'delete from t';", []),
    ("create policy p on t for update using (true);\ncreate policy q on t for delete using (true);", []),
    ("create trigger tr before insert or update or delete on t for each row execute function public.f();", []),
    ("grant select, update, delete, truncate on t to authenticated;\nrevoke update on t from anon;", []),
    ("alter table t add constraint fk foreign key (a) references u (id) on delete cascade on update cascade;", []),
    ("alter table t drop constraint c, alter column a drop default, alter column a drop not null;", []),
    ("alter table t add column b int not null default 0;", []),
    ("comment on table t is 'delete from t; update t set a = 1';", []),
    ("-- update t set a = 1;\n/* delete from t; */ select set_config('a.b', 'c', false);", []),
    ("drop function public.f();\ndrop trigger tr on t;\ndrop view public.v;\ndrop index public.i;", []),
    ("alter table t rename column a to b;\nalter table t set schema private;", []),
    ("select 1 from t for update;", [("data-change", "runs code: select")]),
    ("drop;", []),
    ("alter;", []),
    # Every change in a DO block is found, wherever then/else/in sit in its expressions.
    ("do $$ begin insert into public.t select a from s where a in (1, 2) on conflict (a) do update "
     "set b = 1; end $$;", [("data-change", "insert public.t")]),
    ("do $$ begin\nupdate public.t set a = case when true then 1 else 2 end where a in (1);\n"
     "delete from public.u;\nend $$;", [("data-change", "update public.t"), ("data-change", "delete public.u")]),
    ('do $$ declare x int; begin x := "private".purge(); end $$;', [("data-change", "runs code: private.purge")]),
    ("do $$ declare c refcursor; begin open c for execute $q$delete from public.t$q$; end $$;",
     [("data-change", "runs code: execute")]),
    ("do $$ declare x timestamptz; begin x := now(); end $$;", []),
    ("create function private.purge() returns int language sql as 'select 1';\n"
     "do $$ declare x int; begin x := purge(); end $$;", [("data-change", "runs code: purge")]),
    # Expressions DDL runs on existing rows; those it doesn't run aren't code at migration time.
    ("alter table public.t add column c int default private.f();", [("data-change", "runs code: private.f")]),
    ("create table public.x as select private.f();", [("data-change", "runs code: private.f")]),
    ("alter table public.t add constraint c check (private.valid_text(a));", []),
    ("create table public.x (a text default private.f() check (private.g(a)));", []),
    ("create view public.v (a) as select private.f();\ncreate policy p on public.t using (private.f());", []),
    ("grant execute on function private.f() to authenticated;\ncomment on function private.f() is 'x';", []),
    ("alter type public.comp drop attribute a cascade;", [("data-change", "cascade")]),
    ("refresh materialized view public.mv;", [("data-change", "not checked: refresh")]),
    ("alter extension pg_cron update;", [("data-change", "runs code: alter extension update")]),
    # Markers: on the statement's lines or the lines after the previous statement.
    ("-- data-change: ADR 0044 (sessions get the new limit)\nupdate t set a = 1;", []),
    ("update t set a = 1; -- data-change: ADR 0044", []),
    ("update t\n-- data-change: ADR 0044\nset a = 1;", []),
    ("do $$ begin\n-- data-change: ADR 0044\ndelete from t; end $$;", []),
    ("-- data-change: ADR 0044\nupdate t set a = 1;\nupdate u set a = 1;",
     [("data-change", "update public.u")]),
    ("update t set a = 1; update u set a = 1; -- data-change: ADR 0044",
     [("data-change", "update public.u")]),
    ("do $$ begin\nupdate public.a set x = 1; -- data-change: ADR 0044\ndelete from public.sessions; end $$;",
     [("data-change", "delete public.sessions")]),
    ("do $$ begin\n-- data-change: ADR 0044\nupdate public.a set x = 1;\n-- data-change: ADR 0044\n"
     "delete from public.sessions; end $$;", []),
    ("-- data-change: ADR 9999\nupdate t set a = 1;", [("marker-adr", "ADR 9999 is not in docs/adr")]),
    ("-- data-change: ADR 0044\ncreate table x (a int);", [("marker-unused", "nothing here changes data")]),
    ("-- data-change ADR 0044\nupdate t set a = 1;",
     [("marker-bad", "write it as -- data-change: ADR NNNN"), ("data-change", "update public.t")]),
    ("-- Data-Change: adr 44\nupdate t set a = 1;",
     [("marker-bad", "write it as -- data-change: ADR NNNN"), ("data-change", "update public.t")]),
    # SQL-standard bodies aren't split by the gate, so they're refused.
    ("create function public.f() returns int language sql begin atomic select 1; end;",
     [("unsupported", "begin atomic: write the body dollar-quoted")]),
]

# Findings on the migrations on main, listed by hand (grep for update/delete/truncate/merge/insert,
# drop, cascade, type, rename value, restart, call, perform, execute and top-level select).
REAL = {
    "20261124010000_session_limits.sql": [(85, "data-change", "update auth.sessions")],
    "20261125030000_invite_cleanup.sql": [(72, "data-change", "runs code: select")],
}


class DataChange(unittest.TestCase):
    def test_cases(self):
        import gate
        for sql, want in CASES:
            with self.subTest(sql=sql):
                got = [(kind, detail) for _, kind, detail in gate.check_sql(sql, ADRS)]
                self.assertEqual(got, want)

    def test_finding_line_is_the_statements_keyword(self):
        import gate
        got = gate.check_sql("create table public.n (a int);\n\n-- note\nupdate\n  t set a = 1;", ADRS)
        self.assertEqual(got, [(4, "data-change", "update public.t")])
        got = gate.check_sql("do $$\nbegin\n  delete from t;\nend $$;", ADRS)
        self.assertEqual(got, [(3, "data-change", "delete public.t")])

    def test_functions_defined_in_other_migrations(self):
        import gate
        sql = "do $$ declare x int; begin x := purge(); end $$;"
        self.assertEqual(gate.check_sql(sql, ADRS), [])
        self.assertEqual(gate.check_sql(sql, ADRS, {"purge"}), [(1, "data-change", "runs code: purge")])

    def test_unreadable_sql_is_a_parse_error(self):
        import gate
        for sql in ("select 'unterminated;", "do $$ begin delete from t;", "/* open"):
            with self.subTest(sql=sql):
                with self.assertRaises(gate.ParseError):
                    gate.check_sql(sql, ADRS)

    def test_real_migrations(self):
        import gate
        adrs = {name[:4] for name in os.listdir(os.path.join(ROOT, "docs", "adr")) if name[:4].isdigit()}
        names = sorted(n for n in os.listdir(MIGRATIONS) if n.endswith(".sql"))
        self.assertGreaterEqual(len(names), 14)
        for name in names:
            with self.subTest(name=name):
                with open(os.path.join(MIGRATIONS, name), encoding="utf-8") as f:
                    got = gate.check_sql(f.read(), adrs)
                self.assertEqual(got, REAL.get(name, []))


def git(repo, *args):
    return subprocess.run(["git", "-C", repo, *args], check=True, capture_output=True, text=True).stdout


class Git(unittest.TestCase):
    """Each test builds main with two migrations and an ADR, then a branch that changes something."""

    OLD1 = "20260101000000_one.sql"
    OLD2 = "20260102000000_two.sql"

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.repo = self.tmp.name
        git(self.repo, "init", "-q", "-b", "main")
        git(self.repo, "config", "user.name", "Test")
        git(self.repo, "config", "user.email", "test@example.invalid")
        self.write("docs/adr/0044-something.md", "# 0044\n")
        self.write(f"supabase/migrations/{self.OLD1}", "create table public.t (a int);\n")
        self.write(f"supabase/migrations/{self.OLD2}", "alter table public.t add column b int;\n")
        self.commit("main")
        git(self.repo, "checkout", "-q", "-b", "pr")

    def tearDown(self):
        self.tmp.cleanup()

    def write(self, rel, text):
        path = os.path.join(self.repo, rel)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "w", encoding="utf-8") as f:
            f.write(text)

    def commit(self, msg):
        git(self.repo, "add", "-A")
        git(self.repo, "commit", "-q", "-m", msg)

    def run_gate(self, base="main"):
        p = subprocess.run([sys.executable, "-I", GATE, "--base", base], cwd=self.repo,
                           capture_output=True, text=True)
        self.assertNotIn("Traceback", p.stderr)
        return p.returncode, p.stdout

    def assert_fails(self, kind, path):
        code, out = self.run_gate()
        self.assertEqual(code, 1, out)
        self.assertIn(f"supabase/migrations/{path}", out)
        self.assertIn(f": {kind}:", out)

    def test_new_migration_passes(self):
        self.write("supabase/migrations/20260103000000_three.sql", "create table public.u (a int);\n")
        self.commit("new")
        self.assertEqual(self.run_gate(), (0, ""))

    def test_no_change_passes(self):
        self.write("README.md", "x\n")
        self.commit("other")
        self.assertEqual(self.run_gate(), (0, ""))

    def test_edited_migration_fails(self):
        self.write(f"supabase/migrations/{self.OLD1}", "create table public.t (a bigint);\n")
        self.commit("edit")
        self.assert_fails("edited", self.OLD1)

    def test_whitespace_edit_fails(self):
        self.write(f"supabase/migrations/{self.OLD2}", "alter table public.t add column b int;\n\n")
        self.commit("edit")
        self.assert_fails("edited", self.OLD2)

    def test_mode_change_fails(self):
        os.chmod(os.path.join(self.repo, "supabase/migrations", self.OLD1), 0o755)
        self.commit("chmod")
        self.assert_fails("edited", self.OLD1)

    def test_deleted_migration_fails(self):
        os.remove(os.path.join(self.repo, "supabase/migrations", self.OLD2))
        self.commit("delete")
        self.assert_fails("deleted", self.OLD2)

    def test_renamed_migration_fails(self):
        os.rename(os.path.join(self.repo, "supabase/migrations", self.OLD2),
                  os.path.join(self.repo, "supabase/migrations", "20260109000000_two.sql"))
        self.commit("rename")
        self.assert_fails("deleted", self.OLD2)

    def test_edit_then_revert_passes(self):
        self.write(f"supabase/migrations/{self.OLD1}", "create table public.t (a bigint);\n")
        self.commit("edit")
        self.write(f"supabase/migrations/{self.OLD1}", "create table public.t (a int);\n")
        self.commit("revert")
        self.assertEqual(self.run_gate(), (0, ""))

    def test_new_migration_before_the_last_on_main_fails(self):
        self.write("supabase/migrations/20260101120000_between.sql", "create table public.u (a int);\n")
        self.commit("between")
        self.assert_fails("out-of-order", "20260101120000_between.sql")

    def test_new_migration_behind_a_newer_one_on_main_fails(self):
        self.write("supabase/migrations/20260104000000_mine.sql", "create table public.u (a int);\n")
        self.commit("mine")
        git(self.repo, "checkout", "-q", "main")
        self.write("supabase/migrations/20260105000000_theirs.sql", "create table public.v (a int);\n")
        self.commit("theirs")
        git(self.repo, "checkout", "-q", "pr")
        self.assert_fails("out-of-order", "20260104000000_mine.sql")

    def test_bad_name_fails(self):
        for name in ("2026010300000_short.sql", "20260103000000_Upper.sql", "20260103000000_x.SQL",
                     "20260103000000-dash.sql", "notes.txt"):
            with self.subTest(name=name):
                self.write(f"supabase/migrations/{name}", "select set_config('a.b', 'c', false);\n")
                self.commit(name)
                self.assert_fails("bad-name", name)
                git(self.repo, "reset", "-q", "--hard", "HEAD~1")

    def test_unmarked_data_change_in_new_migration_fails(self):
        self.write("supabase/migrations/20260103000000_fix.sql", "update public.t set a = 1;\n")
        self.commit("fix")
        self.assert_fails("data-change", "20260103000000_fix.sql")
        code, out = self.run_gate()
        self.assertIn("supabase/migrations/20260103000000_fix.sql:1: data-change: update public.t", out)

    def test_marked_data_change_passes(self):
        self.write("supabase/migrations/20260103000000_fix.sql",
                   "-- data-change: ADR 0044\nupdate public.t set a = 1;\n")
        self.commit("fix")
        self.assertEqual(self.run_gate(), (0, ""))

    def test_marker_needs_the_adr_on_the_branch(self):
        self.write("supabase/migrations/20260103000000_fix.sql",
                   "-- data-change: ADR 0045\nupdate public.t set a = 1;\n")
        self.commit("fix")
        self.assert_fails("marker-adr", "20260103000000_fix.sql")
        self.write("docs/adr/0045-fix.md", "# 0045\n")
        self.commit("adr")
        self.assertEqual(self.run_gate(), (0, ""))

    def test_reads_committed_files_not_the_working_tree(self):
        self.write("supabase/migrations/20260103000000_fix.sql", "update public.t set a = 1;\n")
        self.commit("fix")
        self.write("supabase/migrations/20260103000000_fix.sql",
                   "-- data-change: ADR 0044\nupdate public.t set a = 1;\n")
        self.assert_fails("data-change", "20260103000000_fix.sql")

    def test_function_defined_in_another_migration_is_seen(self):
        self.write("supabase/migrations/20260103000000_def.sql",
                   "create function public.purge() returns int language sql as 'select 1';\n")
        self.write("supabase/migrations/20260104000000_use.sql",
                   "do $$ declare x int; begin x := purge(); end $$;\n")
        self.commit("use")
        code, out = self.run_gate()
        self.assertEqual((code, out), (1, "supabase/migrations/20260104000000_use.sql:1: data-change: "
                                          "runs code: purge\n"))

    def test_unreadable_new_migration_is_an_error(self):
        self.write("supabase/migrations/20260103000000_bad.sql", "select 'unterminated;\n")
        self.commit("bad")
        code, out = self.run_gate()
        self.assertEqual(code, 2, out)

    def test_unknown_base_is_an_error(self):
        code, out = self.run_gate(base="no-such-ref")
        self.assertEqual(code, 2, out)


if __name__ == "__main__":
    unittest.main(verbosity=2)
