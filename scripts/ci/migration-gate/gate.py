#!/usr/bin/env python3
"""Migration gate (issue #56, ADR 0045; bug class 9): a migration on main never changes, and a new
migration that changes rows that already exist says so. CI runs it in the Lint job on pull requests:

  python3 -I scripts/ci/migration-gate/gate.py --base "$BASE_SHA"

Usage: python3 -I scripts/ci/migration-gate/gate.py --base REV [--head REV]
       python3 -I scripts/ci/migration-gate/gate.py FILE.sql...   (the data-change check only)

It compares commits, not the working tree. Base is main; the checks use the merge base of base and
head (in CI, head is the PR's merge commit, so that is main's tip), plus main's tip itself:
  edited        a migration from main whose content or mode differs at head
  deleted       a migration from main missing at head (a rename is a delete and an add)
  bad-name      a new file in supabase/migrations not named <14 digits>_<lower_snake>.sql
  out-of-order  a new migration that doesn't sort after every migration on main (the CLI would
                skip it on a database that already has the later ones)
and, in each new migration, every statement that runs at migration time (not function bodies):
  data-change   it writes rows: insert, update, delete, truncate, merge (also in WITH and DO),
                drop table, drop column, a column type or generation-expression change, a CASCADE
                that isn't a foreign key action, drop extension, drop owned, an enum value rename,
                a sequence restart; or it runs code the gate can't see: a top-level select other
                than set_config, call, alter extension update, and in DML, DO blocks, ALTER TABLE
                (outside CHECK) and CREATE TABLE AS: execute, perform, a schema-qualified call
                outside pg_catalog, or an unqualified call of a function some migration defines;
                or it is a top-level statement the gate doesn't know
                The one exemption: an insert into a table this file created earlier, by the same
                schema-qualified name, at top level, not temp or "if not exists", with no trigger
                or rule on it yet
  marker-bad    a comment mentions data-change but isn't "-- data-change: ADR NNNN"
  marker-adr    the marker's ADR isn't in docs/adr at head
  marker-unused a marker with no change to excuse
  unsupported   a BEGIN ATOMIC body (the gate can't split it)
Each change (one per line) needs its own marker "-- data-change: ADR NNNN [why]", on a line after
the previous change (or the previous statement's end) up to the change's own line; the last change
in a statement may also have it anywhere up to the statement's end. The ADR records why the change
is safe and the owner's OK. Output: FILE[:LINE]: KIND: DETAIL. Exit 0 clean, 1 findings, 2 a git or
parse error.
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
# Words after which a plpgsql statement starts (DDL pieces of a DO body).
STARTS = {"begin", "then", "else", "loop", "in"}
SAFE_FIRST = {"create", "grant", "revoke", "comment", "set", "reset", "security", "begin", "commit",
              "start", "end", "savepoint", "release", "lock", "analyze", "vacuum", "reindex",
              "cluster", "notify", "import"}
QUIET_SCHEMAS = {"pg_catalog", "information_schema"}
# A name( after these is a table, type or function being named, not called.
NOT_CALL = {"into", "table", "references", "function", "procedure", "routine", "aggregate", "on",
            "only", "view", "type", "trigger"}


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
    """(schema.name, index after, qualified) for a name at toks[i]; unqualified reads as public."""
    first = ident(at(toks, i))
    if first is None:
        return None, i, False
    if op(at(toks, i + 1)) == "." and ident(at(toks, i + 2)) is not None:
        return f"{first}.{ident(at(toks, i + 2))}", i + 3, True
    return f"public.{first}", i + 1, False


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
        name, i, _ = name_at(toks, i)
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
                name, _, _ = name_at(toks, j + 1)
                if name:
                    names.add(name.split(".", 1)[1])
    return names


class Ctx:
    def __init__(self, defined):
        self.created = set()  # schema-qualified tables this file created, open to inserts
        self.defined = defined  # bare names of functions migrations define


def scan_dml(toks, ctx, plpgsql):
    """Every row write in a token list where statements start after ; ( ) and plpgsql words."""
    hits = []
    for i, t in enumerate(toks):
        w = kw(t)
        if plpgsql and w == "execute" and kw(at(toks, i + 1)) not in ("function", "procedure", "on"):
            hits.append((t.line, "runs code: execute"))
            continue
        prev = at(toks, i - 1)
        if not (prev is None or op(prev) in (";", "(", ")") or kw(prev) in STARTS):
            continue
        if w == "update" and kw(at(toks, i + 1)) != "set":
            name, _, _ = name_at(toks, skip(toks, i + 1, "only"))
            if name:
                hits.append((t.line, f"update {name}"))
        elif w == "delete" and kw(at(toks, i + 1)) == "from":
            name, _, _ = name_at(toks, skip(toks, i + 2, "only"))
            if name:
                hits.append((t.line, f"delete {name}"))
        elif w == "truncate":
            names = names_list(toks, skip(toks, i + 1, "table"))
            if names:
                hits.append((t.line, "truncate " + ", ".join(names)))
        elif w == "merge" and kw(at(toks, i + 1)) == "into":
            name, _, _ = name_at(toks, skip(toks, i + 2, "only"))
            if name:
                hits.append((t.line, f"merge {name}"))
        elif w == "insert" and kw(at(toks, i + 1)) == "into":
            name, _, qualified = name_at(toks, i + 2)
            if name and not (qualified and name in ctx.created):
                hits.append((t.line, f"insert {name}"))
        elif plpgsql and w in ("perform", "call"):
            hits.append((t.line, f"runs code: {w}"))
    return hits


def calls(toks, ctx):
    """Calls of code that may write: schema-qualified outside pg_catalog, or a migration's function."""
    hits = []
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
            if name not in ctx.defined:
                continue
        if kw(prev) not in NOT_CALL:
            hits.append((line, f"runs code: {name}"))
    return hits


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
    return [t.line for i, t in enumerate(toks)
            if kw(t) == "cascade" and kw(at(toks, i - 1)) not in ("delete", "update")]


def scan_do(toks, ctx):
    """Every change in a DO body. Row writes and execute are found in the whole body; DDL pieces
    (after ; begin then else loop in) are checked like top-level statements, the rest for calls."""
    hits = scan_dml(toks, ctx, True)
    pieces, cur = [], []
    for t in toks:
        if op(t) == ";" or kw(t) in STARTS:
            if cur:
                pieces.append(cur)
            cur = []
        else:
            cur.append(t)
    if cur:
        pieces.append(cur)
    for piece in pieces:
        if kw(piece[0]) in ("create", "alter", "drop"):
            hits += scan_statement(piece, ctx, [], record=False)
        else:
            hits += calls(piece, ctx)
    return hits


def only_set_config(toks):
    i = 1
    if kw(at(toks, 1)) == "pg_catalog" and op(at(toks, 2)) == ".":
        i = 3
    if kw(at(toks, i)) != "set_config" or op(at(toks, i + 1)) != "(" or op(toks[-1]) != ")":
        return False
    return not any(toks[j].kind == "word" and op(at(toks, j + 1)) == "("
                   for j in range(i + 2, len(toks) - 1))


def alter_table(toks):
    i = skip(toks, 2, "if", "exists")
    i = skip(toks, i, "only")
    table, i, _ = name_at(toks, i)
    if table is None:
        return []
    hits, depth, action = [], 0, True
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
            if kw(t) == "drop" and kw(at(toks, i + 1)) != "constraint":
                hits.append((t.line, f"drop column {table}"))
            elif kw(t) == "alter":
                j = skip(toks, i + 1, "column") + 1
                if kw(at(toks, j)) == "type" or (kw(at(toks, j)) == "set" and kw(at(toks, j + 1)) == "data"):
                    hits.append((t.line, f"column type {table}"))
                elif kw(at(toks, j)) == "set" and kw(at(toks, j + 1)) == "expression":
                    hits.append((t.line, f"column expression {table}"))
        i += 1
    return hits


def scan_statement(toks, ctx, comments, record=True):
    """Every change in one statement, [(line, detail)]. record=False (inside DO, where a create may
    not run) never adds to the tables open to inserts."""
    first, w, w1 = toks[0], kw(toks[0]), kw(at(toks, 1))
    words = [kw(t) for t in toks]
    if w == "do":
        body = next((t for t in toks if t.kind in ("str", "estr", "dollar")), None)
        if body is None:
            return []
        btoks, bcomments = lex(body.val, body.line)
        comments.extend(bcomments)
        return scan_do(btoks, ctx)
    if w in ("update", "delete", "truncate", "merge", "insert"):
        return scan_dml(toks, ctx, False) + calls(toks, ctx)
    if w == "with":
        dml = scan_dml(toks, ctx, False)
        return dml + calls(toks, ctx) if dml else [(first.line, "runs code: select")]
    if w == "select":
        return [] if only_set_config(toks) else [(first.line, "runs code: select")]
    if w == "call":
        return [(first.line, "runs code: call")]
    if w == "drop":
        if cascades(toks):
            return [(first.line, "drop cascade")]
        if w1 == "table":
            names = names_list(toks, skip(toks, 2, "if", "exists"))
            return [(first.line, "drop table " + ", ".join(names))] if names else []
        if w1 in ("extension", "owned"):
            return [(first.line, f"drop {w1}")]
        return []
    if w == "alter":
        hits = [(line, "cascade") for line in cascades(toks)]
        if w1 == "table":
            return alter_table(toks) + calls(outside_check(toks), ctx) + hits
        if w1 == "type" and any(a == "rename" and b == "value" for a, b in zip(words, words[1:])):
            return [(first.line, "enum rename")] + hits
        if w1 == "sequence" and "restart" in words:
            return [(first.line, "sequence restart")]
        if w1 == "extension" and "update" in words:
            return [(first.line, "runs code: alter extension update")]
        return hits
    if w == "create":
        i = skip(toks, 1, "or", "replace")
        if kw(at(toks, i)) in ("global", "local"):
            i += 1
        temp = kw(at(toks, i)) in ("temp", "temporary", "unlogged")
        if temp:
            i += 1
        if kw(at(toks, i)) in ("trigger", "rule", "constraint"):
            for j in range(len(toks)):
                ctx.created.discard(name_at(toks, j)[0])
            return []
        if kw(at(toks, i)) == "table":
            plain = skip(toks, i + 1, "if", "not", "exists") == i + 1
            name, k, qualified = name_at(toks, skip(toks, i + 1, "if", "not", "exists"))
            if kw(at(toks, k)) == "as":
                return calls(toks[k:], ctx)
            if record and name and plain and qualified and not temp:
                ctx.created.add(name)
        return []
    if w in SAFE_FIRST:
        return []
    return [(first.line, f"not checked: {w or first.val}")]


def check_sql(text, adrs, defined=()):
    """Data-change findings [(line, kind, detail)] for one migration. defined: bare names of
    functions other migrations create. Raises ParseError."""
    toks, comments = lex(text)
    ctx = Ctx(set(defined) | defined_functions(toks))
    findings, changes, prev_end = [], [], 0
    for stoks, end, atomic in split(toks):
        if atomic is not None:
            findings.append((atomic, "unsupported", "begin atomic: write the body dollar-quoted"))
        else:
            hits, lines = [], set()
            for line, detail in sorted(scan_statement(stoks, ctx, comments), key=lambda h: h[0]):
                if line not in lines:
                    lines.add(line)
                    hits.append((line, detail))
            lo = prev_end
            for k, (line, detail) in enumerate(hits):
                changes.append((lo, end if k == len(hits) - 1 else line, line, detail))
                lo = line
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
    for lo, hi, line, detail in changes:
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
    last = max((os.path.basename(p) for p in list(seen) + list(tip)), default="")
    texts, defined = {}, set()
    for p, (_, sha) in now.items():
        if p.endswith(".sql"):
            texts[p] = git("cat-file", "blob", sha).decode("utf-8")
            try:
                defined |= defined_functions(lex(texts[p])[0])
            except ParseError as e:
                raise ParseError(f"{p}: {e}") from e
    for p in sorted(set(now) - set(seen) - set(tip)):
        name = p[len(MIGRATIONS) + 1:]
        if not NAME_RE.fullmatch(name):
            out.append(f"{p}: bad-name: name it <14-digit UTC timestamp>_<lower_snake_case>.sql")
            continue
        if name <= last:
            out.append(f"{p}: out-of-order: must sort after {last}, the last migration on main")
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
