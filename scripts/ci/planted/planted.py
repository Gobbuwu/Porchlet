#!/usr/bin/env python3
"""Planted-case (mutation) runner for the database tests (issue #55, ADR 0049).

A control is a policy clause, a raise, a lock or a constraint in a migration. A test that "covers"
a control but can't fail is the bug class this catches (class 6 in the M3 bug-class review, nine
times). Each manifest case plants one wrong change in one migration (the control removed or
weakened); the tests must then fail. A case no test catches survives, and a survivor fails the job.

    planted.py check   --manifest M          every plant occurs exactly once in its file (no database)
    planted.py run     --manifest M [--cases ID,ID] [--changed FILE,FILE] [--survivors S]
    planted.py judge   --manifest M --survivors S

`run` needs the local Supabase stack (`supabase db start`); it edits the migration in the working
tree for each case and always puts it back. It first runs the unchanged tests: a red baseline would
make every case look caught. `judge` reads the survivors file (a JSON list of case ids) and exits
1 with "SURVIVED <id>" per survivor, 2 for an id the manifest doesn't have, 0 and silence otherwise.

Manifest: {"cases": [{"id", "control", "kind", "file", "plant", "with"}]}. `plant` is the exact text
replaced (it must occur once in `file`), `with` what replaces it; kind is policy, raise, lock or
constraint. A lock is only seen by two sessions, so a lock case runs the race checks
(scripts/ci/db-race-check.sh); every other kind runs the pgTAP files. Both read the working tree.
"""
import argparse
import json
import os
import subprocess
import sys
import time

KINDS = {"policy", "raise", "lock", "constraint"}
ROOT = subprocess.run(("git", "rev-parse", "--show-toplevel"), capture_output=True, text=True,
                      cwd=os.path.dirname(os.path.abspath(__file__))).stdout.strip()
PGTAP = ("npx", "supabase", "test", "db", "supabase/tests/database")
RACE = ("scripts/ci/db-race-check.sh",)
RESET = ("npx", "supabase", "db", "reset", "--local")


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


def check(args):
    cases = cases_of(args.manifest)
    for c in cases.values():
        if c["kind"] not in KINDS:
            raise SystemExit(f"case {c['id']}: kind {c['kind']!r} is not one of {sorted(KINDS)}")
        if "with" not in c:
            raise SystemExit(f"case {c['id']}: no 'with'")
        plant_text(c)
        if c["plant"] == c["with"]:
            raise SystemExit(f"case {c['id']}: the plant changes nothing")
    print(f"{len(cases)} cases, each plant occurs once")


def run_tests(kind):
    """True when the tests pass (nothing caught the change)."""
    cmd = RACE if kind == "lock" else PGTAP
    return subprocess.run(cmd, cwd=ROOT, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode == 0


def reset():
    r = subprocess.run(RESET, cwd=ROOT, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    return r.returncode == 0


def run(args):
    cases = cases_of(args.manifest)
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
            # A change that stops the migrations applying is caught by the migrations themselves.
            how = "migration"
            applied = reset()
            if not applied:
                # Caught only if the unchanged migrations still apply: a stack that is down must
                # fail the job, not score every case as caught.
                with open(path, "w") as f:
                    f.write(text)
                if not reset():
                    raise SystemExit(f"{c['id']}: supabase db reset fails on the unchanged migrations too (stack problem, not a caught plant)")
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
    for name, fn in (("check", check), ("run", run), ("judge", judge)):
        p = sub.add_parser(name)
        p.add_argument("--manifest", required=True)
        p.set_defaults(fn=fn)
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
