#!/usr/bin/env python3
"""Planted-case (mutation) runner for the database tests (issue #55, ADR 0049).

A control is a policy clause, a raise, a lock or a constraint in a migration. A test that "covers"
a control but can't fail is the bug class this catches (class 6 in the M3 bug-class review, nine
times). Each manifest case plants one wrong change in one migration (the control removed or
weakened); the tests must then fail. A case no test catches survives, and a survivor fails the job.

    planted.py check   --manifest M          every plant occurs exactly once in its file, in a function,
                                             policy or constraint no later statement replaces (no database)
    planted.py list    --manifest M [--shard I/N]   the case ids (of one shard)
    planted.py run     --manifest M [--cases ID,ID] [--changed FILE,FILE] [--shard I/N] [--survivors S]
    planted.py judge   --manifest M --survivors S

`run` needs the local Supabase stack (`supabase db start`); it edits the migration in the working
tree for each case and always puts it back. It first runs the unchanged tests: a red baseline would
make every case look caught. `judge` reads the survivors file (a JSON list of case ids) and exits
1 with "SURVIVED <id>" per survivor, 2 for an id the manifest doesn't have, 0 and silence otherwise.

Manifest: {"cases": [{"id", "control", "kind", "file", "plant", "with"}]}. `plant` is the exact text
replaced (it must occur once in `file`), `with` what replaces it; kind is policy, raise, lock or
constraint. A plant that stops the migrations applying counts as a survivor, because no test ran.
A plant in a definition that a later migration replaced changes dead code, so nothing
can catch it (28 of the first 41 cases, issue #262): `check` prints "superseded: <id>: <migration>"
and fails, and `run` checks first. A lock is only seen by two sessions, so a lock case runs the race checks
(scripts/ci/db-race-check.sh); every other kind runs the pgTAP files. Both read the working tree.
"""
import argparse
import json
import os
import re
import subprocess
import sys
import time

KINDS = {"policy", "raise", "lock", "constraint"}
ROOT = subprocess.run(("git", "rev-parse", "--show-toplevel"), capture_output=True, text=True,
                      cwd=os.path.dirname(os.path.abspath(__file__))).stdout.strip()
PGTAP = ("npx", "supabase", "test", "db", "supabase/tests/database")
RACE = ("scripts/ci/db-race-check.sh",)
RESET = ("npx", "supabase", "db", "reset", "--local")
MIGRATIONS = "supabase/migrations"

# The statements that define or replace a function or a policy. Comments are blanked before the match.
_NAME = r'(?:"[^"]+"|[\w$]+)'
_FUNCTION = re.compile(rf"\b(create(?:\s+or\s+replace)?|alter|drop)\s+function\s+(?:if\s+exists\s+)?({_NAME}(?:\s*\.\s*{_NAME})?)", re.I)
_POLICY = re.compile(rf"\b(create|alter|drop)\s+policy\s+(?:if\s+exists\s+)?({_NAME})\s+on\s+(?:only\s+)?({_NAME}(?:\s*\.\s*{_NAME})?)", re.I)


_TABLE = re.compile(rf"\b(?:create|alter)\s+table\s+(?:if\s+(?:not\s+)?exists\s+)?(?:only\s+)?({_NAME}(?:\s*\.\s*{_NAME})?)", re.I)
_CONSTRAINT = re.compile(rf"\bconstraint\s+(?:if\s+exists\s+)?({_NAME})", re.I)


def load(path):
    with open(path) as f:
        return json.load(f)


def cases_of(manifest):
    cases = load(manifest)["cases"]
    return {c["id"]: c for c in cases}


def plant_text(case):
    path = os.path.join(ROOT, case["file"])
    with open(path) as f:
        text = f.read()
    n = text.count(case["plant"])
    if n != 1:
        raise SystemExit(f"case {case['id']}: plant occurs {n} times in {case['file']}, not once")
    return path, text


def plain(name):
    """An identifier as Postgres stores it: folded to lower case unless quoted."""
    return ".".join(p[1:-1] if p.startswith('"') else p.lower() for p in re.findall(r'"[^"]+"|[\w$]+', name))


def without_comments(text):
    """The text with comments blanked, so offsets stay the same."""
    text = re.sub(r"--[^\n]*", lambda m: " " * len(m.group(0)), text)
    return re.sub(r"/\*.*?\*/", lambda m: " " * len(m.group(0)), text, flags=re.S)


def table_at(text, at):
    """The table of the last `create table` or `alter table` before this offset."""
    tables = [m for m in _TABLE.finditer(text) if m.start() < at]
    return plain(tables[-1].group(1)) if tables else None


def definitions(text):
    """(offset, verb, key) of each statement that creates, alters or drops a function or a policy,
    or drops a constraint. A function's key leaves out its arguments: no function here is overloaded,
    and treating an overload as a replacement fails loudly instead of missing one."""
    text = without_comments(text)
    found = [(m.start(), m.group(1).lower(), "function " + plain(m.group(2))) for m in _FUNCTION.finditer(text)]
    found += [(m.start(), m.group(1).lower(), f"policy {plain(m.group(2))} on {plain(m.group(3))}") for m in _POLICY.finditer(text)]
    found += [(m.start(), "drop", f"constraint {plain(m.group(1))} on {table_at(text, m.start())}")
              for m in _CONSTRAINT.finditer(text) if re.search(r"\bdrop\s+$", text[:m.start()], re.I)]
    return sorted(found)


def constraint_key(case):
    """The constraint the plant weakens: the name it is given, or the one Postgres makes from the
    table and the column the line starts with."""
    path, text = plant_text(case)
    text = without_comments(text)
    at = text.index(case["plant"])
    table = table_at(text, at)
    line = text[text.rfind("\n", 0, at) + 1:at + len(case["plant"])]
    # In `alter table .. add constraint name` the check may stand on the next line.
    named = _CONSTRAINT.findall(line) or _CONSTRAINT.findall(text[text.rfind(";", 0, at) + 1:at] if "," not in text[text.rfind(";", 0, at) + 1:at] else "")
    column = re.match(rf"\s*({_NAME})", line)
    name = plain(named[-1]) if named else f"{table.split('.')[-1]}_{plain(column.group(1))}_check"
    return at, f"constraint {name} on {table}"


def superseded_by(case, defs):
    """The migration that later replaces the function, policy or constraint the plant sits in, or None. `defs`
    is every migration's definitions() by path from the root, in the order they apply."""
    path, text = plant_text(case)
    at = text.index(case["plant"])
    end = at + len(case["plant"])
    here = os.path.relpath(path, ROOT)
    if case["kind"] == "constraint":
        start, key = constraint_key(case)
    else:
        # The statement the plant starts in, or, when it starts above one, the first it holds.
        before = [d for d in defs[here] if d[0] <= at and not d[2].startswith("constraint ")]
        before = before or [d for d in defs[here] if d[0] < end][:1]
        if not before:
            raise SystemExit(f"case {case['id']}: the plant is in no function or policy of {case['file']}")
        start, _, key = before[-1]
    for name, found in defs.items():
        if name < here:
            continue
        for offset, verb, other in found:
            # `alter function` changes owner or settings, never the body.
            if other == key and (name > here or offset > start) and not (verb == "alter" and key.startswith("function")):
                return os.path.basename(name)
    return None


def check_cases(cases):
    """Fails on a malformed case, a plant that is not in its file once, and a plant in dead code."""
    for c in cases.values():
        if c["kind"] not in KINDS:
            raise SystemExit(f"case {c['id']}: kind {c['kind']!r} is not one of {sorted(KINDS)}")
        if "with" not in c:
            raise SystemExit(f"case {c['id']}: no 'with'")
        plant_text(c)
        if c["plant"] == c["with"]:
            raise SystemExit(f"case {c['id']}: the plant changes nothing")
    folder = os.path.join(ROOT, MIGRATIONS)
    defs = {}
    for name in sorted(n for n in os.listdir(folder) if n.endswith(".sql")):
        with open(os.path.join(folder, name)) as f:
            defs[f"{MIGRATIONS}/{name}"] = definitions(f.read())
    dead = [(c["id"], later) for c in cases.values() if (later := superseded_by(c, defs))]
    for case_id, later in dead:
        print(f"superseded: {case_id}: {later}")
    if dead:
        raise SystemExit(f"{len(dead)} cases plant into a definition that a later migration replaces: move them to it")


def check(args):
    cases = cases_of(args.manifest)
    check_cases(cases)
    print(f"{len(cases)} cases, each plant occurs once, in a live definition")


def shard_of(cases, shard):
    """Every N-th case from the I-th, so the slow kinds, which sit together, spread over the shards."""
    if shard is None:
        return cases
    m = re.fullmatch(r"([1-9]\d*)/([1-9]\d*)", shard)
    if not m or int(m[1]) > int(m[2]):
        raise SystemExit(f"shard {shard!r} is not I/N with I from 1 to N")
    return cases[int(m[1]) - 1::int(m[2])]


def list_cases(args):
    for c in shard_of(list(cases_of(args.manifest).values()), args.shard):
        print(c["id"])


def run_tests(kind):
    """True when the tests pass (nothing caught the change)."""
    cmd = RACE if kind == "lock" else PGTAP
    return subprocess.run(cmd, cwd=ROOT, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode == 0


def reset():
    r = subprocess.run(RESET, cwd=ROOT, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    return r.returncode == 0


def run(args):
    cases = cases_of(args.manifest)
    check_cases(cases)
    chosen = list(cases.values())
    if args.cases:
        wanted = args.cases.split(",")
        unknown = [w for w in wanted if w not in cases]
        if unknown:
            raise SystemExit(f"unknown case ids: {unknown}")
        chosen = [cases[w] for w in wanted]
    if args.changed is not None:
        files = {os.path.basename(f) for f in args.changed.split(",") if f}
        chosen = [c for c in chosen if os.path.basename(c["file"]) in files]
    chosen = shard_of(chosen, args.shard)
    survivors = []
    started = time.time()
    # Baseline: the unchanged migrations must pass both suites, or "caught" means nothing.
    if not reset():
        raise SystemExit("baseline: supabase db reset failed")
    for kind in sorted({c["kind"] == "lock" for c in chosen}):
        label = "race checks" if kind else "pgTAP"
        if not run_tests("lock" if kind else "raise"):
            raise SystemExit(f"baseline: {label} fail on the unchanged migrations")
    for c in chosen:
        path, text = plant_text(c)
        t0 = time.time()
        try:
            with open(path, "w") as f:
                f.write(text.replace(c["plant"], c["with"]))
            # A change that stops the migrations applying ran no test, so it proves nothing about them.
            how = "NOT APPLIED"
            applied = reset()
            if not applied:
                # Tells a broken plant from a stack that is down, which fails the job at once.
                with open(path, "w") as f:
                    f.write(text)
                if not reset():
                    raise SystemExit(f"{c['id']}: supabase db reset fails on the unchanged migrations too (stack problem, not the plant)")
                survivors.append(c["id"])
            if applied:
                how = "tests"
                if run_tests(c["kind"]):
                    survivors.append(c["id"])
                    how = "SURVIVED"
        finally:
            with open(path, "w") as f:
                f.write(text)
        print(f"{c['id']:<40} {how:<10} {time.time() - t0:6.0f} s", flush=True)
    reset()
    print(f"{len(chosen)} cases in {time.time() - started:.0f} s, {len(survivors)} survived", flush=True)
    if args.survivors:
        with open(args.survivors, "w") as f:
            json.dump(survivors, f)
    return judge_ids(set(cases), survivors)


def judge_ids(known, survivors):
    unknown = [s for s in survivors if s not in known]
    if unknown:
        print(f"not in the manifest: {unknown}", file=sys.stderr)
        return 2
    for s in survivors:
        print(f"SURVIVED {s}")
    return 1 if survivors else 0


def judge(args):
    known = set(cases_of(args.manifest))
    return judge_ids(known, load(args.survivors))


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    for name, fn in (("check", check), ("list", list_cases), ("run", run), ("judge", judge)):
        p = sub.add_parser(name)
        p.add_argument("--manifest", required=True)
        p.set_defaults(fn=fn)
        if name in ("list", "run"):
            p.add_argument("--shard", help="I/N: only every N-th case, starting at the I-th")
        if name == "run":
            p.add_argument("--cases")
            p.add_argument("--changed", help="comma-separated migration files; only their cases run")
            p.add_argument("--survivors", help="write the survivors' ids here (JSON list)")
        if name == "judge":
            p.add_argument("--survivors", required=True)
    args = ap.parse_args()
    sys.exit(args.fn(args) or 0)


if __name__ == "__main__":
    main()
