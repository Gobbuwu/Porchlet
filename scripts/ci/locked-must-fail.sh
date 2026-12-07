#!/usr/bin/env bash
# ADR 0049: a locked test is merged before the code that makes it pass, so on main every locked
# test must fail, and fail as a test, not as a crash. Fails if any locked gate self-test, pgTAP file
# or Playwright test passes, is skipped, or errors instead of failing, or if a locked file didn't
# run at all.
# Usage: scripts/ci/locked-must-fail.sh scripts  (gate self-tests in scripts/ci/locked/*/test*.py)
#        scripts/ci/locked-must-fail.sh shell (locked shell tests in scripts/ci/locked/*/test*.sh; after
#          `npx supabase start` with Storage, since they use the local database and Storage)
#        scripts/ci/locked-must-fail.sh db    (after `npx supabase db start`)
#        scripts/ci/locked-must-fail.sh e2e   (after the E2E stack and `npm run build`; CI sets
#          PW_RUN=scripts/ci/in-playwright-image.sh to run Playwright in its image)
set -euo pipefail
shopt -s nullglob
fail=0

case "${1:-}" in
  scripts)
    tests=(scripts/ci/locked/*/test*.py)
    if [ "${#tests[@]}" -eq 0 ]; then echo "no locked script tests"; exit 0; fi
    for t in "${tests[@]}"; do
      out=$(python3 -I "$t" 2>&1) && rc=0 || rc=$?
      # unittest ends a failed run with "FAILED (failures=N, errors=M)"; a crash on import or syntax
      # ends with a traceback and no such line, which is not a test failing.
      if [ "$rc" -eq 0 ]; then echo "FAIL: $t passes; a locked test must fail"; fail=1
      elif ! grep -qE '^FAILED \((failures|errors)=' <<<"$out"; then echo "FAIL: $t crashed instead of failing a test"; echo "$out" | tail -5; fail=1
      else echo "ok   $t fails"; fi
    done
    ;;
  shell)
    tests=(scripts/ci/locked/*/test*.sh)
    if [ "${#tests[@]}" -eq 0 ]; then echo "no locked shell tests"; exit 0; fi
    for t in "${tests[@]}"; do
      out=$(bash "$t" 2>&1) && rc=0 || rc=$?
      # A locked shell test prints "FAIL <check>" for each check that fails (the convention of
      # scripts/ci/*/test-*.sh); a crash (missing tool, syntax error) ends without such a line.
      if [ "$rc" -eq 0 ]; then echo "FAIL: $t passes; a locked test must fail"; fail=1
      elif ! grep -q '^FAIL ' <<<"$out"; then echo "FAIL: $t crashed instead of failing a check"; echo "$out" | tail -5; fail=1
      else echo "ok   $t fails"; fi
    done
    ;;
  db)
    files=(supabase/tests/locked/*.test.sql)
    race=(supabase/tests/locked/race/*.sh)
    # Locked race rows can't be run before their function exists (the matrix fails on any unknown
    # function anyway); at least they must parse, so a typo can't hide in a lock.
    for r in "${race[@]}"; do
      if bash -n "$r"; then echo "ok   $r parses"; else echo "FAIL: $r has a syntax error"; fail=1; fi
    done
    if [ "${#files[@]}" -eq 0 ]; then echo "no locked pgTAP files"; exit "$fail"; fi
    log=$(mktemp)
    npx supabase test db "${files[@]}" 2>&1 | sed -e 's/\r//g' -e $'s/\x1b\\[[0-9;]*m//g' >"$log" || true
    for f in "${files[@]}"; do
      name=$(basename "$f")
      line=$(grep -E "/${name//./\\.} \.+" "$log" || true)
      if [ -z "$line" ]; then
        echo "FAIL: $f did not run"; fail=1
      elif grep -qE " \.+ ok *$" <<<"$line"; then
        echo "FAIL: $f passes; a locked test must fail until its code lands"; fail=1
      elif ! grep -qE "Failed [0-9]+/[0-9]+ subtests|^not ok |# Failed test [0-9]+" <<<"$line"$'\n'"$(awk -v n="/$name " 'index($0,n){f=1;next} f&&/\.test\.sql \.\./{exit} f&&/^Test Summary Report/{exit} f' "$log")"; then
        echo "FAIL: $f errored instead of failing a test (no 'not ok' or 'Failed N/M subtests' near it)"; fail=1
      else
        echo "ok   $f fails"
      fi
    done
    [ "$fail" -eq 0 ] || cat "$log"
    rm -f "$log"
    ;;
  e2e)
    mapfile -t specs < <(find e2e/locked -name '*.spec.ts' | sort)
    if [ "${#specs[@]}" -eq 0 ]; then echo "no locked Playwright specs"; exit 0; fi
    json=$(mktemp)
    # shellcheck disable=SC2086 # PW_RUN is a command prefix, split on purpose
    ${PW_RUN:-} npx playwright test --config playwright.locked.config.ts --reporter=json >"$json" || true
    python3 -I - "$json" "${specs[@]}" <<'PY' || fail=1
import json, os, sys
report = json.load(open(sys.argv[1]))
seen, bad = {}, []
def walk(suite):
    for spec in suite.get("specs", []):
        for t in spec.get("tests", []):
            status = [r.get("status") for r in t.get("results", [])]
            seen.setdefault(spec["file"], []).append((spec["title"], t.get("status"), status))
    for s in suite.get("suites", []):
        walk(s)
for s in report.get("suites", []):
    walk(s)
expected = {os.path.relpath(p, "e2e/locked") for p in sys.argv[2:]}
for extra in sorted(set(seen) - expected):
    bad.append("FAIL: the run reported %s, which is not a locked spec on disk" % extra)
for path in sorted(expected):
    tests = seen.get(path, [])
    if not tests:
        bad.append("FAIL: e2e/locked/%s ran no tests" % path)
    for title, outcome, status in tests:
        # Only a real failure counts: the final attempt "failed" or "timedOut". A skipped or
        # interrupted test, or one that passed, can't lock anything.
        if not status or status[-1] not in ("failed", "timedOut"):
            bad.append("FAIL: e2e/locked/%s: '%s' is %s; a locked test must fail" % (path, title, status[-1] if status else "not run"))
        else:
            print("ok   e2e/locked/%s: '%s' %s" % (path, title, status[-1]))
print("\n".join(bad))
sys.exit(1 if bad else 0)
PY
    rm -f "$json"
    ;;
  *) echo "usage: $0 scripts|shell|db|e2e" >&2; exit 2 ;;
esac
exit "$fail"
