#!/usr/bin/env python3
"""Tests for the migration gate (issue #56, bug class 9). Run: python3 -I scripts/ci/migration-gate/test.py

Two parts: the data-change check on SQL text (edge cases written by hand, and the real migrations
on main, whose expected findings were listed by hand from their statements, not from the gate's
output), and the git checks in a temporary repository (an edited, deleted or renamed migration, a
new one out of order, reusing a version or badly named, an unmarked data change in a new one).

The data-change check is an allow-list: a statement passes unmarked only in a form known not to
write rows or run code on them. So most cases below are things it must flag.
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


def dc(detail):
    return [("data-change", detail)]


# (SQL, expected [(kind, detail)]). Unqualified table names read as public.
CASES = [
    # Row writes, wherever the table was created (a new table's rows can reach old ones through
    # triggers, partitions, defaults and renames, so there is no exemption).
    ("update public.t set a = 1;", dc("update public.t")),
    ("UPDATE ONLY T SET A = 1;", dc("update public.t")),
    ('update "Odd"."T" set a = 1;', dc("update Odd.T")),
    ("delete from private.x where true;", dc("delete private.x")),
    ("truncate table a, private.b cascade;", dc("truncate public.a, private.b")),
    ("merge into t using s on t.id = s.id when matched then update set a = 1 "
     "when not matched then insert values (s.id);", dc("merge public.t")),
    ("insert into t values (1) on conflict (id) do update set a = 1;", dc("insert public.t")),
    ("insert into storage.buckets (id, name) values ('x', 'x');", dc("insert storage.buckets")),
    ("create table public.n (a int);\ninsert into public.n values (1);", dc("insert public.n")),
    ("create table public.n partition of public.w for values in ('x');\ninsert into public.n values (1);",
     dc("insert public.n")),
    ("with d as (delete from t returning *) select * from d;", dc("runs code: with")),
    ("with x as (select 1) select 1;", dc("runs code: with")),
    ("copy t from stdin;", dc("not checked: copy")),
    # Code run at migration time.
    ("select cron.schedule('j', '17 * * * *', 'select 1');", dc("runs code: select")),
    ("select set_config('a', 'b', false), public.\"evil\"();", dc("runs code: select")),
    ("select set_config('search' || '_path', 'cron', false);", dc("runs code: select")),
    ("select 1 from t for update;", dc("runs code: select")),
    ("call public.p();", dc("runs code: call")),
    ("do $$ begin create table public.x (a int); end $$;", dc("runs code: do")),
    ("do language 'plpgsql' $$begin delete from public.w; end$$;", dc("runs code: do")),
    ("do E'begin\\x20delete from public.w; end';", dc("runs code: do")),
    ("explain analyze delete from t;", dc("not checked: explain")),
    ("execute stmt;", dc("not checked: execute")),
    ("refresh materialized view public.mv;", dc("not checked: refresh")),
    ("create table public.n as select private.f();", dc("runs code: create table as")),
    ("create table public.n as with d as (delete from public.w returning *) select * from d;",
     dc("runs code: create table as")),
    ("create table public.x (a) as select public.evil();", dc("runs code: create table as")),
    ("create table public.x with (fillfactor = 70) as select 1;", dc("runs code: create table as")),
    ("create table public.x using heap as select 1;", dc("runs code: create table as")),
    ("create materialized view public.mv as select private.purge_all();", dc("runs code: create materialized")),
    ("create rule r as on insert to public.t do instead nothing;", dc("not checked: create rule")),
    ("create aggregate public.a (int) (sfunc = int4pl, stype = int);", dc("not checked: create aggregate")),
    ("alter extension pg_cron update;", dc("runs code: alter extension update")),
    ("alter publication supabase_realtime add table public.t;", dc("not checked: alter publication")),
    ("drop rule r on public.t;", []),
    ("drop publication p;", dc("not checked: drop publication")),
    # Expressions evaluated on existing rows: calls there need a marker.
    ("alter table public.t add column c int default private.f();", dc("runs code: private.f")),
    ('alter table public.t add column c int default "private".f();', dc("runs code: private.f")),
    ("create index i on public.w (private.f(name));", dc("runs code: private.f")),
    ("create index i on public.w (name) where private.f(name);", dc("runs code: private.f")),
    ("create function private.purge() returns int language sql as 'select 1';\n"
     "alter table public.t add column c int default purge();", dc("runs code: purge")),
    ("set search_path = private, public;\nalter table public.t add column c int default lower('x');",
     dc("runs code: lower")),
    ("select pg_catalog.set_config('search_path', 'cron', false);\ncreate index i on public.w (lower(name));",
     dc("runs code: lower")),
    ("alter table public.t add column c timestamptz not null default now();", []),
    ("alter table public.t add column c text default pg_catalog.lower('X');", []),
    ("alter table public.t add column c varchar(80) default lower('x'), add column d numeric(10, 2);", []),
    ("create index i on public.t using gin (a);", []),
    ("alter table public.t add constraint c check (char_length(a) < 80);", []),
    # An unqualified call that isn't a known built-in is unknown code (renames, quoting, search_path).
    ("alter table public.t add column c int default purge();", dc("runs code: purge")),
    ('alter table public.t add column c int default "evil"();', dc("runs code: evil")),
    ("alter function public.harmless() rename to sneaky;\nalter table public.t add column c int default sneaky();",
     dc("runs code: sneaky")),
    ("alter table public.t add column c bigint default nextval('public.s');", dc("runs code: nextval")),
    ('set "search_path" = cron, public;\nalter table public.t add column c int default lower(\'x\');',
     dc("runs code: lower")),
    # CHECK on existing rows runs its calls (PostgreSQL doesn't make a check read-only).
    ("alter table public.t add constraint c check (public.evil(id) is not null);", dc("runs code: public.evil")),
    ("alter domain public.d add constraint c check (private.f(value));", dc("runs code: private.f")),
    ("alter table public.t validate constraint c;", dc("alter table public.t: validate")),
    ("create index i on public.w (lower(name)) where name is not null;", []),
    # Column, table and type rewrites.
    ("drop table public.t;", dc("drop table public.t")),
    ("drop table if exists a, b;", dc("drop table public.a, public.b")),
    ("drop function public.f() cascade;", dc("drop cascade")),
    ("drop schema s cascade;", dc("drop cascade")),
    ("drop extension pg_cron;", dc("drop extension")),
    ("drop owned by someone;", dc("drop owned")),
    ("alter table t drop column a;", dc("drop column public.t")),
    ("alter table t drop a;", dc("drop column public.t")),
    ("alter table if exists only t drop column if exists a;", dc("drop column public.t")),
    ("alter table t add column b int, drop column a;", dc("drop column public.t")),
    ("alter table t alter column a type bigint;", dc("column type public.t")),
    ("alter table t alter a set data type text using a::text;", dc("column type public.t")),
    ("alter table t alter column g set expression as (a + 1);", dc("column expression public.t")),
    ("alter table public.w alter column id restart with 1;", dc("identity restart public.w")),
    ("alter table public.w attach partition public.old for values in ('x');", dc("alter table public.w: attach")),
    ("alter table public.w detach partition public.p;", dc("alter table public.w: detach")),
    ("alter table public.n inherit public.w;", dc("alter table public.n: inherit")),
    ("alter table public.w frobnicate;", dc("alter table public.w: frobnicate")),
    ("alter table public.w drop constraint c cascade;", dc("cascade")),
    ("alter table public.t drop constraint update cascade;", dc("cascade")),
    ("drop schema delete cascade;", dc("drop cascade")),
    ("drop type public.update cascade;", dc("drop cascade")),
    ("alter table public.w alter column id set increment by 1 restart with 1;", dc("identity restart public.w")),
    ("alter table public.w alter column id set generated by default restart;", dc("identity restart public.w")),
    ("alter type public.kind rename value 'a' to 'b';", dc("enum rename")),
    ("alter type public.comp drop attribute a cascade;", dc("alter type: drop attribute")),
    ("alter sequence public.s restart with 1;", dc("sequence restart")),
    ("alter;", dc("not checked: alter")),
    ("drop;", dc("not checked: drop")),
    # Forms on the allow-list.
    ("select set_config('search_path', '', false);", []),
    ("create table public.x (a text default private.f() check (private.g(a)), b int references public.y (id) "
     "on delete cascade);", []),
    ("create table if not exists public.x (like public.y);", []),
    ("create temp table x (a int);", []),
    ("create schema if not exists private;\ncreate extension if not exists pg_cron with schema pg_catalog;", []),
    ("create function public.f() returns void language plpgsql as $$ begin update t set a = 1; "
     "delete from t; truncate t; end $$;", []),
    ("create or replace procedure public.p() language sql as 'delete from t';", []),
    ("create policy p on t for update using (private.f());\ncreate policy q on t for delete using (true);", []),
    ("create trigger tr before insert or update or delete on t for each row execute function public.f();", []),
    ("create constraint trigger tr after insert on t deferrable for each row execute function public.f();", []),
    ("create view public.v (a) as select private.f();\ncreate or replace view public.v as select 1;", []),
    ("create type public.k as enum ('a');\ncreate domain public.d as text check (value <> '');", []),
    ("create sequence public.s;\ncreate unique index i on public.t (a);", []),
    ("grant select, update, delete, truncate on t to authenticated;\nrevoke update on t from anon;", []),
    ("grant execute on function private.f() to authenticated;\ncomment on function private.f() is 'x';", []),
    ("alter default privileges in schema public revoke all on tables from anon;", []),
    ("alter function public.f() security definer;\nalter function public.f() set search_path = '';", []),
    ("alter policy p on public.t using (private.f());", []),
    ("alter table t enable row level security;\nalter table t force row level security;", []),
    ("alter table t add constraint fk foreign key (a) references u (id) on delete cascade on update cascade;", []),
    ("alter table public.t add constraint c check (private.valid_text(a)) not valid;",
     dc("runs code: private.valid_text")),
    ("alter table t drop constraint c, alter column a drop default, alter column a drop not null;", []),
    ("alter table t alter column a set default 1, alter column a set not null;", []),
    ("alter table t add column b int not null default 0;", []),
    ("alter table private.h add column id bigint generated always as identity primary key;", []),
    ("alter table t rename column a to b;\nalter table t rename to u;\nalter table u set schema private;", []),
    ("alter table t owner to postgres;\nalter table t disable trigger tr;", []),
    ("alter type public.k add value 'b';\nalter sequence public.s owned by public.t.a;", []),
    ("alter index public.i rename to j;\nalter view public.v rename to w;", []),
    ("drop function public.f();\ndrop trigger tr on t;\ndrop view public.v;\ndrop index public.i;\n"
     "drop policy p on t;\ndrop type public.k;", []),
    ("comment on table t is 'delete from t; update t set a = 1';", []),
    ("-- update t set a = 1;\n/* delete from t; */ select set_config('a.b', 'c', false);", []),
    ("begin;\nlock table public.t in share mode;\ncommit;", []),
    # Markers: one per statement, on its lines or the lines after the previous statement.
    ("-- data-change: ADR 0044 (sessions get the new limit)\nupdate t set a = 1;", []),
    ("update t set a = 1; -- data-change: ADR 0044", []),
    ("update t\n-- data-change: ADR 0044\nset a = 1;", []),
    ("do $$ begin\n-- data-change: ADR 0044\ndelete from t; end $$;", []),
    ("-- data-change: ADR 0044\nupdate t set a = 1;\nupdate u set a = 1;", dc("update public.u")),
    ("update t set a = 1; update u set a = 1; -- data-change: ADR 0044", dc("update public.u")),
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

# Findings on the migrations on main, listed by hand from each file's top-level statements (the
# rest are create/alter/drop of functions, triggers, policies, plain tables and indexes without
# calls, grants, revokes, comments, an extension and RLS switches).
REAL = {
    "20261123000000_private_schema_and_grant_defaults.sql": [(15, "data-change", "insert private.instance")],
    "20261124010000_session_limits.sql": [(27, "data-change", "insert private.session_limits"),
                                          (85, "data-change", "update auth.sessions")],
    "20261125030000_invite_cleanup.sql": [(72, "data-change", "runs code: select")],
    # PR #82: four CHECKs that call private.valid_text on existing tables (they validate old rows).
    "20261202000000_text_rule_on_names.sql": [(line, "data-change", "runs code: private.valid_text")
                                              for line in (23, 27, 31, 34)],
}


class DataChange(unittest.TestCase):
    def test_cases(self):
        import gate
        for sql, want in CASES:
            with self.subTest(sql=sql):
                got = [(kind, detail) for _, kind, detail in gate.check_sql(sql, ADRS)]
                self.assertEqual(got, want)

    def test_finding_line_is_the_statements_first_word(self):
        import gate
        got = gate.check_sql("create table public.n (a int);\n\n-- note\nupdate\n  t set a = 1;", ADRS)
        self.assertEqual(got, [(4, "data-change", "update public.t")])
        got = gate.check_sql("alter table public.t\n  add column c int default private.f();", ADRS)
        self.assertEqual(got, [(2, "data-change", "runs code: private.f")])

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
        # The mode is set in the index only (the gate reads commits), so no file on disk changes mode.
        git(self.repo, "update-index", "--chmod=+x", f"supabase/migrations/{self.OLD1}")
        git(self.repo, "commit", "-q", "-m", "chmod")
        self.assertIn("100755", git(self.repo, "ls-tree", "HEAD", f"supabase/migrations/{self.OLD1}"))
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

    def test_new_migration_reusing_a_version_on_main_fails(self):
        self.write("supabase/migrations/20260102000000_zz.sql", "create table public.u (a int);\n")
        self.commit("same version")
        self.assert_fails("out-of-order", "20260102000000_zz.sql")

    def test_two_new_migrations_with_one_version_fail(self):
        self.write("supabase/migrations/20260103000000_a.sql", "create table public.u (a int);\n")
        self.write("supabase/migrations/20260103000000_b.sql", "create table public.v (a int);\n")
        self.commit("twins")
        self.assert_fails("duplicate-version", "20260103000000_b.sql")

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

    def test_unknown_call_in_a_new_migration_fails(self):
        self.write("supabase/migrations/20260103000000_def.sql",
                   "create function public.purge() returns int language sql as 'select 1';\n")
        self.write("supabase/migrations/20260104000000_use.sql",
                   "alter table public.t add column c int default purge();\n")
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
