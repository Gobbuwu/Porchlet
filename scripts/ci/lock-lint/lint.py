#!/usr/bin/env python3
"""Lock lint (issues #53, #54, ADR 0044; bug class 2): finds a table read without a row lock in a
function that writes as its definer. CI runs it in the Lint job on every migration with the
reviewed baseline:

  python3 -I scripts/ci/lock-lint/lint.py --baseline scripts/ci/lock-lint/baseline.txt \
    supabase/migrations/*.sql

Usage: python3 -I scripts/ci/lock-lint/lint.py [--summary] [--baseline FILE] FILE.sql...

Run it on every migration at once, in order: it checks each function as it stands after all of
them (CREATE OR REPLACE, ALTER FUNCTION/PROCEDURE/ROUTINE security, RENAME, SET SCHEMA, DROP), and
every callee resolves.
Checked functions: every `security definer` function that writes (insert, update, delete, merge,
truncate, or dynamic SQL, which may write; or calls a function that writes), plus every function
they call by a `public.` or `private.` name, transitively. In a checked function, each query block
(select or perform, the FROM of an UPDATE, the USING of a DELETE or MERGE) that reads a table needs
`for update`, `for no key update`, `for share` or `for key share` (on itself, or on a query that
has it as a FROM subquery), or a `-- nolock: <reason>` comment on the line of that table.

Output, one finding per line: FILE:LINE: FUNCTION: KIND: DETAIL
  unlocked-read   TABLE   a read with no lock clause
  lock-of                 a lock clause naming tables (FOR ... OF): not analysed
  dynamic-sql             EXECUTE: not analysed
  nolock-reason           a nolock comment with no reason
  nolock-unused           a nolock comment on a line with nothing to excuse
  missing-callee  NAME    a checked function calls a public./private. function not in the inputs
--summary adds "summary: FUNCTION: reads=N locked=M checked=yes|no" per function.
--baseline FILE: findings reviewed before the lint was a gate, in migrations that can't change. One
per line, written as the lint prints it, then two spaces, '#' and why it is safe. Blank lines and
lines starting with '#' are skipped. A listed finding is not reported; these are:
  baseline-reason         a baseline entry with no reason
  baseline-stale          a baseline entry the lint no longer finds (remove it)
  baseline-new            a baseline entry in a migration from BASELINE_BEFORE on: new code
                          takes a lock or a "-- nolock: <reason>" comment instead
Exit 0: no finding. 1: findings. 2: parse failure: input it can't read or lex, a statement with no
ending ';', an E'' body, or an ALTER of security or name on a function not in the inputs (fail
closed).

Limits (by design of a text lint): overloads are told apart by name only; triggers fired by a
write aren't followed; it knows nothing about lock order or which lock covers which read.
"""
import os
import re
import sys

LOCK_STRENGTH = ("update", "share", "no", "key")
FROM_END = {"where", "group", "having", "order", "limit", "offset", "for", "window", "into",
            "returning", "union", "intersect", "except", "set"}
BLOCK_END = {"then", "loop", "union", "intersect", "except", "when", "else", "end"}


# The first migration written under the gate (issue #54). The baseline holds only findings in
# migrations before it, which can't be edited.
BASELINE_BEFORE = "20261201230000"


class ParseError(Exception):
    pass


class Tok:
    __slots__ = ("kind", "val", "kw", "line")

    def __init__(self, kind, val, line, kw=None):
        self.kind, self.val, self.line, self.kw = kind, val, line, kw

    def __repr__(self):
        return f"{self.kind}:{self.val}@{self.line}"


DOLLAR_RE = re.compile(r"\$([A-Za-z_][A-Za-z0-9_]*)?\$")
WORD_RE = re.compile(r"[A-Za-z_][A-Za-z0-9_$]*")


def lex(text, line=1):
    """Tokens (word, num, str, dollar, op) and comments [(line, text)]. Raises ParseError."""
    toks, comments, i, n = [], [], 0, len(text)
    while i < n:
        c = text[i]
        if c == "\n":
            line += 1
            i += 1
        elif c.isspace():
            i += 1
        elif text.startswith("--", i):
            j = text.find("\n", i)
            j = n if j < 0 else j
            comments.append((line, text[i + 2:j]))
            i = j
        elif text.startswith("/*", i):
            depth, j, start = 1, i + 2, line
            while depth:
                if j >= n:
                    raise ParseError(f"line {start}: unterminated block comment")
                if text.startswith("/*", j):
                    depth, j = depth + 1, j + 2
                elif text.startswith("*/", j):
                    depth, j = depth - 1, j + 2
                else:
                    j += 1
            comments.append((start, text[i + 2:j - 2]))
            line += text.count("\n", i, j)
            i = j
        elif c == "'":
            i, line = lex_quoted(text, i, line, "'", toks, "str")
        elif c == '"':
            i, line = lex_quoted(text, i, line, '"', toks, "qident")
        elif c == "$" and DOLLAR_RE.match(text, i):
            tag = DOLLAR_RE.match(text, i).group(0)
            j = text.find(tag, i + len(tag))
            if j < 0:
                raise ParseError(f"line {line}: unterminated dollar quote {tag}")
            toks.append(Tok("dollar", text[i + len(tag):j], line))
            line += text.count("\n", i, j + len(tag))
            i = j + len(tag)
        elif WORD_RE.match(text, i):
            w = WORD_RE.match(text, i).group(0)
            j = i + len(w)
            if w.lower() in ("e", "u&", "b", "x") and j < n and text[j] == "'":
                i, line = lex_quoted(text, j, line, "'", toks, "estr" if w.lower() == "e" else "str")
            else:
                toks.append(Tok("word", w, line, w.lower()))
                i = j
        elif c.isdigit():
            j = i
            while j < n and (text[j].isalnum() or text[j] == "."):
                j += 1
            toks.append(Tok("num", text[i:j], line))
            i = j
        elif text.startswith("::", i):
            toks.append(Tok("op", "::", line))
            i += 2
        else:
            toks.append(Tok("op", c, line))
            i += 1
    return toks, comments


def lex_quoted(text, i, line, q, toks, kind):
    """A quoted token; str and qident values have their doubled quotes undone, estr stays raw."""
    start, j, n, backslash = line, i + 1, len(text), kind == "estr"
    while True:
        if j >= n:
            raise ParseError(f"line {start}: unterminated {kind}")
        ch = text[j]
        if backslash and ch == "\\":
            j += 2
            continue
        if ch == q:
            if j + 1 < n and text[j + 1] == q:
                j += 2
                continue
            break
        j += 1
    val = text[i + 1:j]
    toks.append(Tok(kind, val if backslash else val.replace(q + q, q), start))
    return j + 1, line + text.count("\n", i, j + 1)


def is_kw(t, *words):
    return t is not None and t.kind == "word" and t.kw in words


def at(toks, i):
    return toks[i] if 0 <= i < len(toks) else None


def ident(t):
    """A name part: an unquoted word folded to lower case, or a quoted identifier as written."""
    if t is not None and t.kind == "word":
        return t.kw
    if t is not None and t.kind == "qident":
        return t.val
    return None


def is_op(t, val):
    return t is not None and t.kind == "op" and t.val == val


def qualified_name(toks, k, what):
    """schema.name at toks[k]; returns (name, index after it). Raises ParseError otherwise."""
    schema, name = ident(at(toks, k)), ident(at(toks, k + 2))
    if schema is None or not is_op(at(toks, k + 1), ".") or name is None:
        line = at(toks, k).line if at(toks, k) else "end"
        raise ParseError(f"line {line}: {what} name must be schema-qualified")
    return f"{schema}.{name}", k + 3


class Func:
    def __init__(self, name, line, definer, body, body_line):
        self.name, self.line, self.definer = name, line, definer
        self.toks, self.comments = lex(body, body_line)
        self.blocks = []      # (first_line, last_line, [(line, table)], lock, lock_of)
        self.calls = []       # (line, qualified name)
        self.dynamic = []     # lines of EXECUTE
        self.writes = False
        self.inherited = set()  # select tokens inside a FROM item of a locked query
        self.analyse()

    def analyse(self):
        t = self.toks
        depths, d = [], 0
        for k, tok in enumerate(t):
            if tok.kind == "op" and tok.val in "([":
                d += 1
            elif tok.kind == "op" and tok.val in ")]":
                d -= 1
                if d < 0:
                    raise ParseError(f"{self.name}: line {tok.line}: unbalanced ')'")
            depths.append(d if not (tok.kind == "op" and tok.val in "([") else d - 1)
        if d != 0:
            raise ParseError(f"{self.name}: unbalanced '('")
        self.depths = depths
        ctes = {t[k].kw or t[k].val for k in range(1, len(t) - 2)
                if t[k].kind in ("word", "qident") and is_kw(t[k + 1], "as")
                and (is_kw(t[k - 1], "with", "recursive") or (t[k - 1].kind == "op" and t[k - 1].val == ","))
                and self.opens_query(k + 2)}
        for k, tok in enumerate(t):
            prev = t[k - 1] if k else None
            nxt = t[k + 1] if k + 1 < len(t) else None
            if is_kw(tok, "insert") and is_kw(nxt, "into"):
                self.writes = True
            elif is_kw(tok, "merge") and is_kw(nxt, "into"):
                self.writes = True
                self.block(k, ctes, from_word="using")
            elif is_kw(tok, "truncate"):
                self.writes = True
            elif is_kw(tok, "delete") and is_kw(nxt, "from") and not is_kw(prev, "on"):
                self.writes = True
                self.block(k, ctes, from_word="using")
            elif is_kw(tok, "update") and not is_kw(prev, "for", "key", "do", "on"):
                self.writes = True
                self.block(k, ctes, from_word="from")
            elif is_kw(tok, "execute"):
                self.writes = True
                self.dynamic.append(tok.line)
            elif is_kw(tok, "select", "perform"):
                self.block(k, ctes, from_word="from")
            if (ident(tok) in ("public", "private") and is_op(nxt, ".") and ident(at(t, k + 2)) is not None
                    and is_op(at(t, k + 3), "(") and not is_kw(prev, "into", "references", "table")):
                self.calls.append((tok.line, f"{ident(tok)}.{ident(t[k + 2])}"))

    def opens_query(self, k):
        t = self.toks
        while k < len(t) and is_kw(t[k], "not", "materialized"):
            k += 1
        return (k + 1 < len(t) and t[k].kind == "op" and t[k].val == "("
                and is_kw(t[k + 1], "select", "values", "with", "insert", "update", "delete"))

    def first_select(self, m):
        """The SELECT that a parenthesised FROM item starting at token m runs: past extra
        parentheses and a leading WITH (its main query, at the WITH's depth). None if there's none."""
        t = self.toks
        while is_op(at(t, m), "("):
            m += 1
        if is_kw(at(t, m), "select"):
            return m
        if is_kw(at(t, m), "with"):
            for n in range(m + 1, len(t)):
                if self.depths[n] < self.depths[m]:
                    return None
                if self.depths[n] == self.depths[m] and is_kw(t[n], "select"):
                    return n
        return None

    def block(self, k, ctes, from_word):
        """One query block from token k at its depth: its tables (FROM items) and lock clause."""
        t, d = self.toks, self.depths[k]
        tables, lock, lock_of, case, in_from, expect_item = [], k in self.inherited, False, 0, False, False
        sub_selects = []
        j = k + 1
        last = t[k].line
        while j < len(t):
            tok = t[j]
            if self.depths[j] < d or (self.depths[j] == d and tok.kind == "op" and tok.val == ";"):
                break
            last = tok.line
            if self.depths[j] == d:
                if is_kw(tok, "case"):
                    case += 1
                elif is_kw(tok, "end") and case:
                    case -= 1
                elif case == 0 and is_kw(tok, *BLOCK_END):
                    break
                elif case == 0 and is_kw(tok, "select", "perform") and j != k:
                    break
                if expect_item and is_kw(tok, "lateral", "only"):
                    pass  # the FROM item follows
                elif expect_item:
                    expect_item = False
                    if is_op(tok, "("):
                        sub = self.first_select(j + 1)
                        if sub is not None:
                            sub_selects.append(sub)
                    elif tok.kind in ("word", "qident"):
                        name, m = ident(tok), j + 1
                        if is_op(at(t, m), ".") and ident(at(t, m + 1)) is not None:
                            name, m = f"{name}.{ident(t[m + 1])}", m + 2
                        if not is_op(at(t, m), "(") and not ("." not in name and name in ctes):
                            tables.append((tok.line, name))
                if is_kw(tok, from_word) and not is_kw(t[j - 1], "distinct"):
                    in_from = expect_item = True
                elif in_from and (is_kw(tok, "join") or (tok.kind == "op" and tok.val == ",")):
                    expect_item = True
                elif in_from and is_kw(tok, *FROM_END):
                    in_from = False
                if case == 0 and is_kw(tok, "for") and j + 1 < len(t) and is_kw(t[j + 1], *LOCK_STRENGTH):
                    lock = from_word == "from" and not is_kw(t[k], "update")
                    m = j + 1
                    while m < len(t) and is_kw(t[m], "no", "key", "update", "share"):
                        m += 1
                    lock_of = lock_of or is_kw(t[m] if m < len(t) else None, "of")
            j += 1
        if lock and not lock_of:
            # PostgreSQL applies a query's lock clause to the tables of its FROM subqueries too.
            self.inherited.update(sub_selects)
        if tables:
            self.blocks.append((t[k].line, last, tables, lock, lock_of))


def parse_file(path, state):
    """Runs the file's statements on state (qualified name -> (path, Func)), so it ends up holding
    each function as it stands after them: CREATE [OR REPLACE] sets it, ALTER changes its security
    or name, DROP removes it."""
    with open(path, encoding="utf-8") as f:
        toks, _ = lex(f.read())
    if toks and not is_op(toks[-1], ";"):
        raise ParseError(f"line {toks[-1].line}: input doesn't end with ';' (truncated?)")
    k = 0
    while k < len(toks):
        first = toks[k]
        m = k + 1
        if is_kw(first, "create") and is_kw(at(toks, m), "or") and is_kw(at(toks, m + 1), "replace"):
            m += 2
        if is_kw(first, "create") and is_kw(at(toks, m), "function", "procedure"):
            fn = parse_function(toks, m + 1)
            state.pop(fn.name, None)
            state[fn.name] = (path, fn)
        elif is_kw(first, "alter") and is_kw(at(toks, m), "function", "procedure", "routine"):
            parse_alter(toks, m + 1, state)
        elif is_kw(first, "drop") and is_kw(at(toks, m), "function", "procedure", "routine"):
            parse_drop(toks, m + 1, state)
        else:
            k += 1
            continue
        k = m + 1


def statement_end(toks, k, start, what):
    """Index of the ';' that ends the statement (at paren depth 0), or ParseError."""
    depth = 0
    while k < len(toks):
        if is_op(toks[k], "("):
            depth += 1
        elif is_op(toks[k], ")"):
            depth -= 1
        elif depth == 0 and is_op(toks[k], ";"):
            return k
        k += 1
    raise ParseError(f"line {start}: {what} has no ending ';'")


def parse_function(toks, k):
    start = toks[k].line if at(toks, k) else "end"
    name, k = qualified_name(toks, k, "function")
    end = statement_end(toks, k, start, f"function {name}")
    definer, body, depth = False, None, 0
    for i in range(k, end):
        tok = toks[i]
        if is_op(tok, "("):
            depth += 1
        elif is_op(tok, ")"):
            depth -= 1
        elif depth == 0 and is_kw(tok, "security") and is_kw(toks[i + 1], "definer"):
            definer = True
        elif depth == 0 and is_kw(tok, "as") and toks[i + 1].kind in ("dollar", "str", "estr"):
            body = toks[i + 1]
    if body is None:
        raise ParseError(f"line {start}: function {name} has no quoted body")
    if body.kind == "estr":
        raise ParseError(f"line {start}: function {name}: an E'' body isn't analysed")
    return Func(name, start, definer, body.val, body.line)


def parse_alter(toks, k, state):
    start = toks[k].line if at(toks, k) else "end"
    name, k = qualified_name(toks, k, "function")
    end = statement_end(toks, k, start, f"alter function {name}")
    definer, new_name, depth = None, name, 0
    for i in range(k, end):
        tok = toks[i]
        if is_op(tok, "("):
            depth += 1
        elif is_op(tok, ")"):
            depth -= 1
        elif depth == 0 and is_kw(tok, "security") and is_kw(at(toks, i + 1), "definer", "invoker"):
            definer = toks[i + 1].kw == "definer"
        elif depth == 0 and is_kw(tok, "rename") and is_kw(at(toks, i + 1), "to"):
            new_name = f"{name.split('.')[0]}.{ident(at(toks, i + 2))}"
        elif depth == 0 and is_kw(tok, "set") and is_kw(at(toks, i + 1), "schema"):
            new_name = f"{ident(at(toks, i + 2))}.{name.split('.', 1)[1]}"
    if definer is None and new_name == name:
        return  # owner, settings and the like: nothing the lint reads
    if "None" in new_name.split("."):
        raise ParseError(f"line {start}: alter function {name}: can't read the new name")
    if name not in state:
        raise ParseError(f"line {start}: alter function {name}: not defined in the inputs")
    path, fn = state.pop(name)
    if definer is not None:
        fn.definer = definer
    fn.name = new_name
    state[new_name] = (path, fn)


def parse_drop(toks, k, state):
    start = toks[k].line if at(toks, k) else "end"
    if is_kw(at(toks, k), "if") and is_kw(at(toks, k + 1), "exists"):
        k += 2
    end = statement_end(toks, k, start, "drop function")
    while k < end:
        name, k = qualified_name(toks, k, "function")
        state.pop(name, None)
        if is_op(at(toks, k), "("):
            depth = 0
            while k < end:
                depth += 1 if is_op(toks[k], "(") else -1 if is_op(toks[k], ")") else 0
                k += 1
                if depth == 0:
                    break
        if not is_op(at(toks, k), ","):
            break
        k += 1


def lint(paths, summary=False, baseline=None):
    by_name = {}
    for p in paths:
        parse_file(p, by_name)
    funcs = list(by_name.values())
    # A function writes if it, or anything it calls, writes. Run it on every migration, so that
    # every public./private. callee resolves; a checked function's unresolved callee is a finding.
    writes = {id(f): f.writes for _, f in funcs}
    changed = True
    while changed:
        changed = False
        for _, f in funcs:
            if not writes[id(f)] and any(writes[id(by_name[c][1])] for _, c in f.calls if c in by_name):
                writes[id(f)] = changed = True
    checked, todo = set(), [f.name for _, f in funcs if f.definer and writes[id(f)]]
    findings = []
    while todo:
        name = todo.pop()
        if name in checked:
            continue
        checked.add(name)
        p, f = by_name[name]
        for line, callee in f.calls:
            if callee in by_name:
                todo.append(callee)
            else:
                findings.append((p, line, f.name, "missing-callee", callee))
    for p, f in funcs:
        if f.name not in checked:
            continue
        nolock, used = {}, set()
        for line, c in f.comments:
            if re.match(r"\s*nolock:", c):
                reason = re.sub(r"^\s*nolock:", "", c).strip()
                nolock[line] = reason if nolock.get(line, reason) else ""

        def escaped(line):
            """A nolock comment excuses the findings on its own line only."""
            if line in nolock:
                used.add(line)
                return True
            return False

        for _, _, tables, lock, lock_of in f.blocks:
            if lock_of:
                if not escaped(tables[0][0]):
                    findings.append((p, tables[0][0], f.name, "lock-of", ""))
            elif not lock:
                findings += [(p, line, f.name, "unlocked-read", table) for line, table in tables
                             if not escaped(line)]
        for line in f.dynamic:
            if not escaped(line):
                findings.append((p, line, f.name, "dynamic-sql", ""))
        for line, reason in nolock.items():
            if not reason:
                findings.append((p, line, f.name, "nolock-reason", ""))
            elif line not in used:
                findings.append((p, line, f.name, "nolock-unused", ""))
    out = [f"{p}:{line}: {fn}: {kind}: {detail}".rstrip() for p, line, fn, kind, detail in sorted(set(findings))]
    if baseline is not None:
        listed = read_baseline(baseline)
        for n, key, reason in listed:
            if not reason:
                out.append(f"{baseline}:{n}: baseline-reason: {key}")
            if os.path.basename(key.split(":", 1)[0]) >= BASELINE_BEFORE:
                out.append(f"{baseline}:{n}: baseline-new: {key}")
            if key not in out:
                out.append(f"{baseline}:{n}: baseline-stale: {key}")
        keys = {key for _, key, _ in listed}
        out = [o for o in out if o not in keys]
    for o in out:
        print(o)
    if summary:
        for p, f in funcs:
            reads = len(f.blocks)
            locked = sum(1 for b in f.blocks if b[3])
            print(f"summary: {f.name}: reads={reads} locked={locked} checked={'yes' if f.name in checked else 'no'}")
    return 1 if out else 0


def read_baseline(path):
    """[(line number, finding, reason)] from a baseline file."""
    entries = []
    with open(path, encoding="utf-8") as f:
        for n, raw in enumerate(f, 1):
            line = raw.rstrip("\n")
            if not line.strip() or line.lstrip().startswith("#"):
                continue
            key, _, reason = line.partition("  #")
            entries.append((n, key.rstrip(), reason.strip()))
    return entries


def main(argv):
    summary = "--summary" in argv
    paths = [a for a in argv if a != "--summary"]
    baseline = None
    if "--baseline" in paths:
        i = paths.index("--baseline")
        if i + 1 >= len(paths):
            print(__doc__, file=sys.stderr)
            return 2
        baseline = paths[i + 1]
        del paths[i:i + 2]
    if not paths:
        print(__doc__, file=sys.stderr)
        return 2
    try:
        return lint(paths, summary, baseline)
    except ParseError as e:
        print(f"lock-lint: parse failure: {e}", file=sys.stderr)
        return 2
    except (OSError, UnicodeDecodeError) as e:
        print(f"lock-lint: parse failure: can't read input: {e}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
