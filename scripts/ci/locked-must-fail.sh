#!/usr/bin/env bash
# ADR 0048: a locked test is merged before the code that makes it pass, so on main every locked
# test must fail. A locked test that passes can't fail, or its code is already there; either way
# it is not a lock. Fails if any locked pgTAP file, or any test in a locked Playwright spec, passes,
# or if a locked file didn't run at all.
# Usage: scripts/ci/locked-must-fail.sh scripts  (gate self-tests in scripts/ci/locked/*/test*.py)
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
      if python3 -I "$t" >/dev/null 2>&1; then echo "FAIL: $t passes; a locked test must fail"; fail=1
      else echo "ok   $t fails"; fi
    done
    ;;
  db)
    files=(supabase/tests/locked/*.test.sql)
    if [ "${#files[@]}" -eq 0 ]; then echo "no locked pgTAP files"; exit 0; fi
    log=$(mktemp)
    npx supabase test db "${files[@]}" >"$log" 2>&1 || true
    for f in "${files[@]}"; do
      name=$(basename "$f")
      if ! grep -qE "/${name//./\\.} \.+" "$log"; then
        echo "FAIL: $f did not run"; fail=1
      elif grep -qE "/${name//./\\.} \.+ ok$" "$log"; then
        echo "FAIL: $f passes; a locked test must fail until its code lands"; fail=1
      else
        echo "ok   $f fails"
      fi
    done
    [ "$fail" -eq 0 ] || cat "$log"
    ;;
  e2e)
    specs=(e2e/locked/*.spec.ts)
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
            seen.setdefault(spec["file"], []).append((spec["title"], status))
    for s in suite.get("suites", []):
        walk(s)
for s in report.get("suites", []):
    walk(s)
for path in sys.argv[2:]:
    name = os.path.basename(path)
    tests = seen.get(name, [])
    if not tests:
        bad.append("FAIL: %s ran no tests" % path)
    for title, status in tests:
        if "passed" in status or not status:
            bad.append("FAIL: %s: '%s' %s; a locked test must fail" % (path, title, status or "did not run"))
        else:
            print("ok   %s: '%s' %s" % (path, title, status[-1]))
print("\n".join(bad))
sys.exit(1 if bad else 0)
PY
    ;;
  *) echo "usage: $0 scripts|db|e2e" >&2; exit 2 ;;
esac
exit "$fail"
