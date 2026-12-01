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
  data-change   it changes rows of a table this file didn't create: update, delete, truncate,
                merge, insert ... on conflict do update, drop table, drop column, a column type or
                generation expression change, drop ... cascade, drop extension, drop owned, an enum
                value rename, a sequence restart; or it runs code the gate can't see (a top-level
                select other than set_config, call, and in a DO block execute, perform, call or a
                schema-qualified function); or it is a statement the gate doesn't know
  marker-bad    a comment mentions data-change but isn't "-- data-change: ADR NNNN"
  marker-adr    the marker's ADR isn't in docs/adr at head
  marker-unused a marker on a statement that changes nothing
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
STARTS = {"begin", "then", "else", "loop", "in"}
SAFE_FIRST = {"create", "grant", "revoke", "comment", "set", "reset", "security", "begin", "commit",
              "start", "end", "savepoint", "release", "lock", "analyze", "vacuum", "reindex",
              "refresh", "cluster", "notify", "import"}
QUIET_SCHEMAS = {"pg_catalog", "information_schema"}


def kw(t):
    return t.kw if t is not None and t.kind == "word" else None


def op(t):
    return t.val if t is not None and t.kind == "op" else None


def at(toks, i):
    return toks[i] if 0 <= i < len(toks) else None


def name_at(toks, i):
    """(schema.name, index after) for a name at toks[i]; unqualified means public."""
    def part(t):
        if t is not None and t.kind == "word":
            return t.kw
        if t is not None and t.kind == "qident":
            return t.val
        return None
    first = part(at(toks, i))
    if first is None:
        return None, i
    if op(at(toks, i + 1)) == "." and part(at(toks, i + 2)) is not None:
        return f"{first}.{part(at(toks, i + 2))}", i + 3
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


def scan_dml(toks, created, plpgsql):
    """First data change in a token list where statements may start after ; ( ) and plpgsql words."""
    def keep(names):
        return [n for n in names if n not in created]
    for i, t in enumerate(toks):
        prev = at(toks, i - 1)
        if not (prev is None or op(prev) in (";", "(", ")") or kw(prev) in STARTS):
            continue
        w = kw(t)
        if w == "update" and kw(at(toks, i + 1)) != "set":
            name, _ = name_at(toks, skip(toks, i + 1, "only"))
            if name and keep([name]):
                return t.line, f"update {name}"
        elif w == "delete" and kw(at(toks, i + 1)) == "from":
            name, _ = name_at(toks, skip(toks, i + 2, "only"))
            if name and keep([name]):
                return t.line, f"delete {name}"
        elif w == "truncate":
            names = keep(names_list(toks, skip(toks, i + 1, "table")))
            if names:
                return t.line, "truncate " + ", ".join(names)
        elif w == "merge" and kw(at(toks, i + 1)) == "into":
            name, _ = name_at(toks, skip(toks, i + 2, "only"))
            if name and keep([name]):
                return t.line, f"merge {name}"
        elif w == "insert" and kw(at(toks, i + 1)) == "into":
            name, _ = name_at(toks, i + 2)
            depth = 0
            for j in range(i + 1, len(toks)):
                o = op(toks[j])
                if o == "(":
                    depth += 1
                elif o == ")":
                    depth -= 1
                if depth < 0 or (o == ";" and depth == 0):
                    break
                if depth == 0 and kw(toks[j]) == "do" and kw(at(toks, j + 1)) == "update":
                    if name and keep([name]):
                        return t.line, f"upsert {name}"
                    break
        elif plpgsql and w in ("execute", "perform", "call"):
            return t.line, f"runs code: {w}"
    return None


def scan_do(toks, created):
    """First data change in a DO body: its statements and the pieces after then/else/loop/begin.
    DDL pieces are checked like top-level statements; the rest for DML and schema-qualified calls
    (a name after into, table or references is a table with a column list, not a call)."""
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
            hit = scan_statement(piece, created, [])
        else:
            hit = scan_dml(piece, created, True)
            for i, t in enumerate(piece):
                if hit:
                    break
                if (t.kind == "word" and t.kw not in QUIET_SCHEMAS and op(at(piece, i + 1)) == "."
                        and op(at(piece, i + 3)) == "("
                        and kw(at(piece, i - 1)) not in ("into", "table", "references")):
                    hit = t.line, f"runs code: {name_at(piece, i)[0]}"
        if hit:
            return hit
    return None


def only_set_config(toks):
    i = 1
    if kw(at(toks, 1)) == "pg_catalog" and op(at(toks, 2)) == ".":
        i = 3
    if kw(at(toks, i)) != "set_config" or op(at(toks, i + 1)) != "(" or op(toks[-1]) != ")":
        return False
    return not any(toks[j].kind == "word" and op(at(toks, j + 1)) == "("
                   for j in range(i + 2, len(toks) - 1))


def alter_table(toks, created):
    i = skip(toks, 2, "if", "exists")
    i = skip(toks, i, "only")
    table, i = name_at(toks, i)
    if table is None or table in created:
        return None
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
            if kw(t) == "drop" and kw(at(toks, i + 1)) != "constraint":
                return t.line, f"drop column {table}"
            if kw(t) == "alter":
                j = skip(toks, i + 1, "column") + 1
                if kw(at(toks, j)) == "type" or (kw(at(toks, j)) == "set" and kw(at(toks, j + 1)) == "data"):
                    return t.line, f"column type {table}"
                if kw(at(toks, j)) == "set" and kw(at(toks, j + 1)) == "expression":
                    return t.line, f"column expression {table}"
        i += 1
    return None


def scan_statement(toks, created, extra_comments):
    """(line, detail) of the statement's first data change, or None. Records tables it creates."""
    first, w = toks[0], kw(toks[0])
    words = [kw(t) for t in toks]
    if w == "do":
        body = next((t for t in toks if t.kind in ("str", "estr", "dollar")), None)
        if body is None:
            return None
        btoks, bcomments = lex(body.val, body.line)
        extra_comments.extend(bcomments)
        return scan_do(btoks, created)
    if w in ("update", "delete", "truncate", "merge", "insert"):
        return scan_dml(toks, created, False)
    if w == "with":
        return scan_dml(toks, created, False) or (first.line, "runs code: select")
    if w == "select":
        return None if only_set_config(toks) else (first.line, "runs code: select")
    if w == "call":
        return first.line, "runs code: call"
    if w == "drop":
        if "cascade" in words:
            return first.line, "drop cascade"
        if words[1] == "table":
            names = [n for n in names_list(toks, skip(toks, 2, "if", "exists")) if n not in created]
            return (first.line, "drop table " + ", ".join(names)) if names else None
        if words[1] in ("extension", "owned"):
            return first.line, f"drop {words[1]}"
        return None
    if w == "alter":
        if words[1] == "table":
            return alter_table(toks, created)
        if words[1] == "type" and any(a == "rename" and b == "value" for a, b in zip(words, words[1:])):
            return first.line, "enum rename"
        if words[1] == "sequence" and "restart" in words:
            return first.line, "sequence restart"
        return None
    if w == "create":
        i = skip(toks, 1, "or", "replace")
        if kw(at(toks, i)) in ("global", "local"):
            i += 1
        if kw(at(toks, i)) in ("temp", "temporary", "unlogged"):
            i += 1
        if kw(at(toks, i)) == "table" and skip(toks, i + 1, "if", "not", "exists") == i + 1:
            name, _ = name_at(toks, i + 1)
            if name:
                created.add(name)
        return None
    if w in SAFE_FIRST:
        return None
    return first.line, f"not checked: {w or first.val}"


def check_sql(text, adrs):
    """Data-change findings [(line, kind, detail)] for one migration. Raises ParseError."""
    toks, comments = lex(text)
    findings, flagged, created, prev_end = [], [], set(), 0
    for stoks, end, atomic in split(toks):
        if atomic is not None:
            findings.append((atomic, "unsupported", "begin atomic: write the body dollar-quoted"))
        else:
            hit = scan_statement(stoks, created, comments)
            if hit:
                flagged.append((prev_end, end, hit))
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
    last = max((os.path.basename(p) for p in list(seen) + list(tip)), default="")
    for p in sorted(set(now) - set(seen) - set(tip)):
        name = p[len(MIGRATIONS) + 1:]
        if not NAME_RE.fullmatch(name):
            out.append(f"{p}: bad-name: name it <14-digit UTC timestamp>_<lower_snake_case>.sql")
            continue
        if name <= last:
            out.append(f"{p}: out-of-order: must sort after {last}, the last migration on main")
        text = git("cat-file", "blob", now[p][1]).decode("utf-8")
        try:
            found = check_sql(text, adrs)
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
            out = []
            for path in argv:
                with open(path, encoding="utf-8") as f:
                    out += [f"{path}:{ln}: {k}: {d}" for ln, k, d in check_sql(f.read(), adrs)]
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
