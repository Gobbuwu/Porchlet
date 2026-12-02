#!/usr/bin/env python3
"""Migration gate (issue #56, ADR 0045; bug class 9): a migration on main never changes, and a new
migration that writes rows, or runs code on them, says so. CI runs it in the Lint job on pull
requests, against the merge commit's main parent:

  python3 -I scripts/ci/migration-gate/gate.py --base HEAD^1

Usage: python3 -I scripts/ci/migration-gate/gate.py --base REV [--head REV]
       python3 -I scripts/ci/migration-gate/gate.py FILE.sql...   (the data-change check only)

It compares commits, not the working tree. Base is main; the checks use the merge base of base and
head (in CI, head is the PR's merge commit, so that is main's tip), plus main's tip itself:
  edited            a migration from main whose content or mode differs at head
  deleted           a migration from main missing at head (a rename is a delete and an add)
  bad-name          a new file in supabase/migrations not named <14 digits>_<lower_snake>.sql
  out-of-order      a new migration whose version (the 14 digits) isn't above every version on
                    main (the CLI skips it, or refuses, on a database that has the later ones)
  duplicate-version two new migrations with one version
and, in each new migration, one check per top-level statement (an allow-list):
  data-change   the statement isn't in a form known not to write rows or run code on them:
                any insert, update, delete, truncate, merge, WITH, DO, CALL, COPY, a select other
                than set_config, CREATE TABLE AS, a materialized view, drop table, drop column, a
                column type, expression or identity change, attach/detach/inherit, a CASCADE that
                isn't a foreign key action, drop extension, drop owned, an enum value rename, a
                type attribute drop or change, a sequence restart, alter extension update; a call
                in an expression run on existing rows (ALTER TABLE outside CHECK, an index) that is
                schema-qualified outside pg_catalog, or unqualified and defined by a migration (or
                any unqualified call once the file changes search_path); and any statement, or
                create/alter/drop form, the gate doesn't list as safe
  marker-bad    a comment mentions data-change but isn't "-- data-change: ADR NNNN"
  marker-adr    the marker's ADR isn't in docs/adr at head
  marker-unused a marker on statements that need none
  unsupported   a BEGIN ATOMIC body (the gate can't split it)
A data-change finding is excused by a marker "-- data-change: ADR NNNN [why]" on a line from the
one after the previous statement's end to the statement's last line (so before it, inside it, or
after its ';' on the same line). The ADR records why the change is safe and the owner's OK.
Output: FILE[:LINE]: KIND: DETAIL. Exit 0 clean, 1 findings, 2 a git or parse error.
"""
import os
import re
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(os.path.dirname(HERE), "lock-lint"))
from lint import ParseError, lex  # noqa: E402  (the lock lint's tokenizer, ADR 0044)

__all__ = ["ParseError", "check_sql"]

MIGRATIONS = "supabase/migrations"
NAME_RE = re.compile(r"\d{14}_[a-z0-9_]+\.sql")
MARKER_RE = re.compile(r"\s*data-change: ADR (\d{4})\b")
# Statements that never write rows or run code on them.
SAFE_FIRST = {"grant", "revoke", "comment", "reset", "security", "begin", "commit", "start", "end",
              "savepoint", "release", "lock", "notify"}
CREATE_SAFE = {"function", "procedure", "trigger", "policy", "view", "type", "domain", "schema",
               "sequence", "extension"}
ALTER_SAFE = {"function", "procedure", "routine", "policy", "view", "schema", "domain", "default",
              "index", "trigger"}
DROP_SAFE = {"function", "procedure", "routine", "trigger", "policy", "view", "materialized",
             "index", "type", "domain", "schema", "sequence", "rule", "aggregate", "operator",
             "cast"}
# ALTER TABLE actions that don't touch rows (add column and constraints are checked apart).
TABLE_ACTIONS_SAFE = {"enable", "disable", "force", "owner", "rename", "set", "reset", "replica",
                      "cluster", "validate"}
QUIET_SCHEMAS = {"pg_catalog", "information_schema"}
# A name( after these is a table, type or function being named, not called.
NOT_CALL = {"into", "table", "references", "function", "procedure", "routine", "aggregate", "on",
            "only", "view", "type", "trigger"}
# Words followed by ( that are syntax, not calls (matters once search_path changes).
SYNTAX_PARENS = {"key", "unique", "check", "references", "exclude", "values", "in", "exists", "any",
                 "all", "some", "array", "row", "cast", "using", "on", "as", "by", "filter",
                 "over", "partition", "with", "include", "where", "and", "or", "not", "table",
                 "into", "default", "primary", "foreign", "generated", "identity", "distinct",
                 "nulls", "storage", "for", "of", "when", "then", "else", "is"}


def kw(t):
    return t.kw if t is not None and t.kind == "word" else None


def op(t):
    return t.val if t is not None and t.kind == "op" else None


def at(toks, i):
    return toks[i] if 0 <= i < len(toks) else None


def ident(t):
    if t is not None and t.kind == "word":
        return t.kw
    if t is not None and t.kind == "qident":
        return t.val
    return None


def name_at(toks, i):
    """(schema.name, index after) for a name at toks[i]; unqualified reads as public."""
    first = ident(at(toks, i))
    if first is None:
        return None, i
    if op(at(toks, i + 1)) == "." and ident(at(toks, i + 2)) is not None:
        return f"{first}.{ident(at(toks, i + 2))}", i + 3
    return f"public.{first}", i + 1


def skip(toks, i, *words):
    """Index after the optional words, in order (e.g. 'if', 'exists')."""
    if all(kw(at(toks, i + n)) == w for n, w in enumerate(words)):
        return i + len(words)
    return i


def names_list(toks, i):
    """Comma-separated names from toks[i]."""
    names = []
    while True:
        i = skip(toks, i, "only")
        name, i = name_at(toks, i)
        if name is None:
            return names
        names.append(name)
        if op(at(toks, i)) == "*":
            i += 1
        if op(at(toks, i)) != ",":
            return names
        i += 1


def split(toks):
    """Top-level statements: [(tokens, end line, begin-atomic line or None)]."""
    out, cur, depth, atomic = [], [], 0, None
    for i, t in enumerate(toks):
        if depth == 0 and kw(t) == "begin" and kw(at(toks, i + 1)) == "atomic":
            depth, atomic = 1, t.line
            cur.append(t)
            continue
        if depth:
            if kw(t) in ("begin", "case"):
                depth += 1
            elif kw(t) == "end":
                depth -= 1
            cur.append(t)
            continue
        if op(t) == ";":
            if cur:
                out.append((cur, t.line, atomic))
            cur, atomic = [], None
            continue
        cur.append(t)
    if cur:
        out.append((cur, cur[-1].line, atomic))
    return out


def defined_functions(toks):
    """Bare names of the functions and procedures a migration creates."""
    names = set()
    for i, t in enumerate(toks):
        if kw(t) == "create":
            j = skip(toks, i + 1, "or", "replace")
            if kw(at(toks, j)) in ("function", "procedure"):
                name, _ = name_at(toks, j + 1)
                if name:
                    names.add(name.split(".", 1)[1])
    return names


class Ctx:
    def __init__(self, defined):
        self.defined = defined  # bare names of functions migrations define
        self.path_changed = False  # this file set search_path: unqualified calls are unknown


def calls(toks, ctx):
    """First call of code that may write: schema-qualified outside pg_catalog, or unqualified and
    defined by a migration (any unqualified call once search_path changed)."""
    for i, t in enumerate(toks):
        if op(at(toks, i + 1)) != "(" or ident(t) is None:
            continue
        if op(at(toks, i - 1)) == ".":
            schema, prev, line = ident(at(toks, i - 2)), at(toks, i - 3), at(toks, i - 2).line
            if schema is None or schema in QUIET_SCHEMAS:
                continue
            name = f"{schema}.{ident(t)}"
        else:
            name, prev, line = ident(t), at(toks, i - 1), t.line
            if not (name in ctx.defined or (ctx.path_changed and t.kind == "word"
                                            and name not in SYNTAX_PARENS)):
                continue
        if kw(prev) not in NOT_CALL:
            return [(line, f"runs code: {name}")]
    return []


def outside_check(toks):
    """The tokens outside CHECK (...) groups: a check expression must not write (ADR 0045)."""
    out, i = [], 0
    while i < len(toks):
        if kw(toks[i]) == "check" and op(at(toks, i + 1)) == "(":
            depth, i = 0, i + 1
            while i < len(toks):
                depth += {"(": 1, ")": -1}.get(op(toks[i]), 0)
                i += 1
                if depth == 0:
                    break
            continue
        out.append(toks[i])
        i += 1
    return out


def cascades(toks):
    """A CASCADE that isn't a foreign key's ON DELETE / ON UPDATE action."""
    return [(t.line, "cascade") for i, t in enumerate(toks)
            if kw(t) == "cascade" and kw(at(toks, i - 1)) not in ("delete", "update")]


def only_set_config(toks, ctx):
    i = 1
    if kw(at(toks, 1)) == "pg_catalog" and op(at(toks, 2)) == ".":
        i = 3
    if kw(at(toks, i)) != "set_config" or op(at(toks, i + 1)) != "(" or op(toks[-1]) != ")":
        return False
    if any(toks[j].kind == "word" and op(at(toks, j + 1)) == "(" for j in range(i + 2, len(toks) - 1)):
        return False
    arg = at(toks, i + 2)
    if arg is None or arg.kind != "str" or arg.val.lower() == "search_path":
        ctx.path_changed = True
    return True


def alter_table(toks):
    """The first ALTER TABLE action not on the allow-list."""
    i = skip(toks, 2, "if", "exists")
    i = skip(toks, i, "only")
    table, i = name_at(toks, i)
    if table is None:
        return [(toks[0].line, "not checked: alter table")]
    depth, action = 0, True
    while i < len(toks):
        t, o = toks[i], op(toks[i])
        if o == "(":
            depth += 1
        elif o == ")":
            depth -= 1
        elif o == "," and depth == 0:
            action = True
            i += 1
            continue
        if action and depth == 0:
            action = False
            w, w1 = kw(t), kw(at(toks, i + 1))
            if w == "add":
                pass  # a column (its default is checked for calls) or a constraint
            elif w == "drop":
                if w1 != "constraint":
                    return [(t.line, f"drop column {table}")]
            elif w == "alter":
                j = skip(toks, i + 1, "column") + 1
                a, b = kw(at(toks, j)), kw(at(toks, j + 1))
                if a == "type" or (a == "set" and b == "data"):
                    return [(t.line, f"column type {table}")]
                if a == "set" and b == "expression":
                    return [(t.line, f"column expression {table}")]
                if a == "restart":
                    return [(t.line, f"identity restart {table}")]
                if a not in ("set", "drop", "add", "reset"):
                    return [(t.line, f"alter table {table}: alter {a}")]
            elif w == "no":
                if w1 != "force":
                    return [(t.line, f"alter table {table}: no {w1}")]
            elif w not in TABLE_ACTIONS_SAFE:
                return [(t.line, f"alter table {table}: {w or t.val}")]
        i += 1
    return []


def dml(toks):
    """The detail for a statement that starts with a row write."""
    w, line = kw(toks[0]), toks[0].line
    if w == "truncate":
        return [(line, "truncate " + ", ".join(names_list(toks, skip(toks, 1, "table"))))]
    i = {"update": 1, "delete": 2, "merge": 2, "insert": 2}[w]
    name, _ = name_at(toks, skip(toks, i, "only"))
    return [(line, f"{w} {name}")]


def scan_statement(toks, ctx, comments):
    """[(line, detail)] for a statement that needs a marker, else []."""
    first, w, w1 = toks[0], kw(toks[0]), kw(at(toks, 1))
    words = [kw(t) for t in toks]
    if w in ("update", "delete", "truncate", "merge", "insert"):
        return dml(toks)
    if w == "do":
        for t in toks:  # markers may sit inside the body
            if t.kind in ("str", "estr", "dollar"):
                comments.extend(lex(t.val, t.line)[1])
        return [(first.line, "runs code: do")]
    if w in ("with", "call"):
        return [(first.line, f"runs code: {w}")]
    if w == "select":
        return [] if only_set_config(toks, ctx) else [(first.line, "runs code: select")]
    if w == "set":
        if "search_path" in words:
            ctx.path_changed = True
        return []
    if w == "create":
        i = skip(toks, 1, "or", "replace")
        if kw(at(toks, i)) in ("global", "local"):
            i += 1
        if kw(at(toks, i)) in ("temp", "temporary", "unlogged", "constraint", "recursive", "unique"):
            i += 1
        what = kw(at(toks, i))
        if what == "table":
            _, k = name_at(toks, skip(toks, i + 1, "if", "not", "exists"))
            return [(first.line, "runs code: create table as")] if kw(at(toks, k)) == "as" else []
        if what == "index":
            return calls(toks, ctx)
        if what == "materialized":
            return [(first.line, "runs code: create materialized")]
        return [] if what in CREATE_SAFE else [(first.line, f"not checked: create {what or ''}".rstrip())]
    if w == "alter":
        if w1 == "table":
            return alter_table(toks) or calls(outside_check(toks), ctx) or cascades(toks)
        if w1 == "type":
            pairs = list(zip(words, words[1:]))
            if ("rename", "value") in pairs:
                return [(first.line, "enum rename")]
            for verb in ("drop", "alter"):
                if (verb, "attribute") in pairs:
                    return [(first.line, f"alter type: {verb} attribute")]
            return cascades(toks)
        if w1 == "sequence":
            return [(first.line, "sequence restart")] if "restart" in words else []
        if w1 == "extension":
            return [(first.line, "runs code: alter extension update")] if "update" in words else []
        if w1 in ALTER_SAFE:
            return cascades(toks)
        return [(first.line, f"not checked: alter {w1 or ''}".rstrip())]
    if w == "drop":
        if cascades(toks):
            return [(first.line, "drop cascade")]
        if w1 == "table":
            return [(first.line, "drop table " + ", ".join(names_list(toks, skip(toks, 2, "if", "exists"))))]
        if w1 in ("extension", "owned"):
            return [(first.line, f"drop {w1}")]
        return [] if w1 in DROP_SAFE else [(first.line, f"not checked: drop {w1 or ''}".rstrip())]
    if w in SAFE_FIRST:
        return []
    return [(first.line, f"not checked: {w or first.val}")]


def check_sql(text, adrs, defined=()):
    """Data-change findings [(line, kind, detail)] for one migration. defined: bare names of
    functions other migrations create. Raises ParseError."""
    toks, comments = lex(text)
    ctx = Ctx(set(defined) | defined_functions(toks))
    findings, flagged, prev_end = [], [], 0
    for stoks, end, atomic in split(toks):
        if atomic is not None:
            findings.append((atomic, "unsupported", "begin atomic: write the body dollar-quoted"))
        else:
            hits = scan_statement(stoks, ctx, comments)
            if hits:
                flagged.append((prev_end, end, hits[0]))
        prev_end = end
    markers = []
    for line, body in comments:
        if "data-change" not in body.lower():
            continue
        m = MARKER_RE.match(body)
        if m is None:
            findings.append((line, "marker-bad", "write it as -- data-change: ADR NNNN"))
            continue
        if m.group(1) not in adrs:
            findings.append((line, "marker-adr", f"ADR {m.group(1)} is not in docs/adr"))
        markers.append([line, m.group(1) in adrs, False])
    for lo, hi, (line, detail) in flagged:
        cover = [mk for mk in markers if lo < mk[0] <= hi]
        for mk in cover:
            mk[2] = True
        if not cover:
            findings.append((line, "data-change", detail))
    for line, valid, used in markers:
        if valid and not used:
            findings.append((line, "marker-unused", "nothing here changes data"))
    return sorted(findings, key=lambda f: f[0])


def git(*args):
    return subprocess.run(["git", *args], check=True, capture_output=True).stdout


def tree(rev, path):
    """{path: (mode, blob)} under path at rev."""
    out = {}
    for entry in git("ls-tree", "-r", "-z", "--full-tree", rev, "--", path).split(b"\0"):
        if entry:
            meta, p = entry.split(b"\t", 1)
            mode, _, sha = meta.decode().split()
            out[p.decode()] = (mode, sha)
    return out


def adr_numbers(names):
    return {os.path.basename(n)[:4] for n in names
            if re.fullmatch(r"\d{4}-.+\.md", os.path.basename(n))}


def check_git(base, head):
    base = git("rev-parse", "--verify", "--end-of-options", base + "^{commit}").decode().strip()
    head = git("rev-parse", "--verify", "--end-of-options", head + "^{commit}").decode().strip()
    mb = git("merge-base", base, head).decode().strip()
    seen, tip, now = tree(mb, MIGRATIONS), tree(base, MIGRATIONS), tree(head, MIGRATIONS)
    adrs = adr_numbers(tree(head, "docs/adr"))
    out = []
    for p, entry in sorted(seen.items()):
        if p not in now:
            out.append(f"{p}: deleted: a migration on main can't be removed or renamed")
        elif now[p] != entry:
            out.append(f"{p}: edited: a migration on main can't change; add a new one")
    for p, entry in sorted(tip.items()):
        if p not in seen and p in now and now[p] != entry:
            out.append(f"{p}: edited: a migration on main can't change; add a new one")
    last = max((os.path.basename(p)[:14] for p in list(seen) + list(tip)), default="")
    texts, defined = {}, set()
    for p, (_, sha) in now.items():
        if p.endswith(".sql"):
            texts[p] = git("cat-file", "blob", sha).decode("utf-8")
            try:
                defined |= defined_functions(lex(texts[p])[0])
            except ParseError as e:
                raise ParseError(f"{p}: {e}") from e
    versions = {}
    for p in sorted(set(now) - set(seen) - set(tip)):
        name = p[len(MIGRATIONS) + 1:]
        if not NAME_RE.fullmatch(name):
            out.append(f"{p}: bad-name: name it <14-digit UTC timestamp>_<lower_snake_case>.sql")
            continue
        if name[:14] <= last:
            out.append(f"{p}: out-of-order: its version must be above {last}, the last on main")
        if name[:14] in versions:
            out.append(f"{p}: duplicate-version: {name[:14]} is also {versions[name[:14]]}")
        versions.setdefault(name[:14], name)
        try:
            found = check_sql(texts[p], adrs, defined)
        except ParseError as e:
            raise ParseError(f"{p}: {e}") from e
        for line, kind, detail in found:
            out.append(f"{p}:{line}: {kind}: {detail}")
    return out


def main(argv):
    try:
        if argv[:1] == ["--base"] and len(argv) in (2, 4) and (len(argv) == 2 or argv[2] == "--head"):
            out = check_git(argv[1], argv[3] if len(argv) == 4 else "HEAD")
        elif argv and not argv[0].startswith("-"):
            adrs = adr_numbers(os.listdir(os.path.join("docs", "adr")))
            texts = {}
            for path in argv:
                with open(path, encoding="utf-8") as f:
                    texts[path] = f.read()
            defined = set().union(*(defined_functions(lex(t)[0]) for t in texts.values()))
            out = [f"{path}:{ln}: {k}: {d}" for path, text in texts.items()
                   for ln, k, d in check_sql(text, adrs, defined)]
        else:
            print(__doc__.split("\n\n")[1], file=sys.stderr)
            return 2
    except subprocess.CalledProcessError as e:
        print(f"git {' '.join(e.cmd[1:])}: {e.stderr.decode(errors='replace').strip()}", file=sys.stderr)
        return 2
    except (ParseError, OSError, UnicodeDecodeError) as e:
        print(f"error: {e}", file=sys.stderr)
        return 2
    for line in out:
        print(line)
    return 1 if out else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
