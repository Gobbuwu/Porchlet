#!/usr/bin/env python3
"""Lock lint prototype (issue #53, bug class 2): finds a table read without a row lock in a
function that writes as its definer. Not a CI gate yet; issue #54 decides that.

Usage: python3 -I scripts/dev/lock-lint/lint.py [--summary] FILE.sql...

Checked functions: every `security definer` function that writes (insert, update, delete, merge,
truncate, or dynamic SQL, which may write), plus every function they call by a `public.` or
`private.` name, transitively. In a checked function, each query block (select or perform, and the
FROM of an UPDATE or the USING of a DELETE) that reads a table needs `for update`, `for no key
update`, `for share` or `for key share`, or a `-- nolock: <reason>` comment on one of its lines.

Output, one finding per line: FILE:LINE: FUNCTION: KIND: DETAIL
  unlocked-read   TABLE   a read with no lock clause
  lock-of                 a lock clause naming tables (FOR ... OF): not analysed
  dynamic-sql             EXECUTE: not analysed
  nolock-reason           a nolock comment with no reason
  missing-callee  NAME    a checked function calls a public./private. function not in the inputs
--summary adds "summary: FUNCTION: reads=N locked=M checked=yes|no" per function.
Exit 0: no finding. 1: findings. 2: parse failure (the input can't be read reliably: fail closed).

Limits (by design of a text lint): overloads are told apart by name only; triggers fired by a
write aren't followed; it knows nothing about lock order or which lock covers which read.
"""
import re
import sys

LOCK_STRENGTH = ("update", "share", "no", "key")
FROM_END = {"where", "group", "having", "order", "limit", "offset", "for", "window", "into",
            "returning", "union", "intersect", "except", "set"}
BLOCK_END = {"then", "loop", "union", "intersect", "except", "when", "else", "end"}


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
            i, line = lex_quoted(text, i, line, "'", False, toks, "str")
        elif c == '"':
            i, line = lex_quoted(text, i, line, '"', False, toks, "qident")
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
                i, line = lex_quoted(text, j, line, "'", w.lower() == "e", toks, "str")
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


def lex_quoted(text, i, line, q, backslash, toks, kind):
    start, j, n = line, i + 1, len(text)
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
    toks.append(Tok(kind, text[i + 1:j], start))
    return j + 1, line + text.count("\n", i, j + 1)


def is_kw(t, *words):
    return t is not None and t.kind == "word" and t.kw in words


class Func:
    def __init__(self, name, line, definer, body, body_line):
        self.name, self.line, self.definer = name, line, definer
        self.toks, self.comments = lex(body, body_line)
        self.blocks = []      # (first_line, last_line, [(line, table)], lock, lock_of)
        self.calls = []       # (line, qualified name)
        self.dynamic = []     # lines of EXECUTE
        self.writes = False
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
            if is_kw(tok, "insert", "merge") and is_kw(nxt, "into"):
                self.writes = True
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
            if (is_kw(tok, "public", "private") and nxt is not None and nxt.kind == "op" and nxt.val == "."
                    and k + 3 < len(t) and t[k + 2].kind == "word" and t[k + 3].kind == "op"
                    and t[k + 3].val == "(" and not is_kw(prev, "into", "references", "table")):
                self.calls.append((tok.line, f"{tok.kw}.{t[k + 2].kw}"))

    def opens_query(self, k):
        t = self.toks
        while k < len(t) and is_kw(t[k], "not", "materialized"):
            k += 1
        return (k + 1 < len(t) and t[k].kind == "op" and t[k].val == "("
                and is_kw(t[k + 1], "select", "values", "with", "insert", "update", "delete"))

    def block(self, k, ctes, from_word):
        """One query block from token k at its depth: its tables (FROM items) and lock clause."""
        t, d = self.toks, self.depths[k]
        tables, lock, lock_of, case, in_from, expect_item = [], False, False, 0, False, False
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
                if expect_item:
                    expect_item = False
                    if tok.kind in ("word", "qident") and not is_kw(tok, "lateral", "only"):
                        name, m = tok.val if tok.kind == "qident" else tok.kw, j + 1
                        if m + 1 < len(t) and t[m].kind == "op" and t[m].val == ".":
                            name, m = f"{name}.{t[m + 1].val if t[m + 1].kind == 'qident' else t[m + 1].kw}", m + 2
                        is_call = m < len(t) and t[m].kind == "op" and t[m].val == "("
                        if not is_call and not ("." not in name and name in ctes):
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
        if tables:
            self.blocks.append((t[k].line, last, tables, lock, lock_of))


def parse_file(path):
    with open(path, encoding="utf-8") as f:
        toks, _ = lex(f.read())
    funcs, k = [], 0
    while k < len(toks):
        if is_kw(toks[k], "create"):
            m = k + 1
            if is_kw(toks[m], "or") and is_kw(toks[m + 1], "replace"):
                m += 2
            if is_kw(toks[m], "function", "procedure"):
                funcs.append(parse_function(toks, m + 1))
                k = m + 1
                continue
        k += 1
    return funcs


def parse_function(toks, k):
    start = toks[k].line
    if toks[k].kind != "word" or toks[k + 1].val != "." or toks[k + 2].kind != "word":
        raise ParseError(f"line {start}: function name must be schema-qualified")
    name = f"{toks[k].kw}.{toks[k + 2].kw}"
    definer, body, depth, k = False, None, 0, k + 3
    while k < len(toks):
        tok = toks[k]
        if tok.kind == "op" and tok.val == "(":
            depth += 1
        elif tok.kind == "op" and tok.val == ")":
            depth -= 1
        elif depth == 0 and tok.kind == "op" and tok.val == ";":
            break
        elif depth == 0 and is_kw(tok, "security") and is_kw(toks[k + 1], "definer"):
            definer = True
        elif depth == 0 and is_kw(tok, "as") and toks[k + 1].kind in ("dollar", "str"):
            body = toks[k + 1]
        k += 1
    if body is None:
        raise ParseError(f"line {start}: function {name} has no quoted body")
    return Func(name, start, definer, body.val, body.line)


def lint(paths, summary=False):
    funcs = []
    for p in paths:
        funcs += [(p, f) for f in parse_file(p)]
    by_name = {f.name: (p, f) for p, f in funcs}
    checked, todo = set(), [f.name for _, f in funcs if f.definer and f.writes]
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
        nolock = [(line, re.sub(r"^\s*nolock:", "", c).strip()) for line, c in f.comments
                  if re.match(r"\s*nolock:", c)]

        def escaped(first, last, line0):
            reasons = [r for line, r in nolock if first <= line <= last]
            if reasons and not all(reasons):
                findings.append((p, line0, f.name, "nolock-reason", ""))
                return True
            return bool(reasons)

        for first, last, tables, lock, lock_of in f.blocks:
            if escaped(first, last, tables[0][0]):
                continue
            if lock_of:
                findings.append((p, tables[0][0], f.name, "lock-of", ""))
            elif not lock:
                findings += [(p, line, f.name, "unlocked-read", table) for line, table in tables]
        for line in f.dynamic:
            if not escaped(line, line, line):
                findings.append((p, line, f.name, "dynamic-sql", ""))
    for p, line, fn, kind, detail in sorted(set(findings)):
        print(f"{p}:{line}: {fn}: {kind}: {detail}")
    if summary:
        for p, f in funcs:
            reads = len(f.blocks)
            locked = sum(1 for b in f.blocks if b[3])
            print(f"summary: {f.name}: reads={reads} locked={locked} checked={'yes' if f.name in checked else 'no'}")
    return 1 if findings else 0


def main(argv):
    summary = "--summary" in argv
    paths = [a for a in argv if a != "--summary"]
    if not paths:
        print(__doc__, file=sys.stderr)
        return 2
    try:
        return lint(paths, summary)
    except ParseError as e:
        print(f"lock-lint: parse failure: {e}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
