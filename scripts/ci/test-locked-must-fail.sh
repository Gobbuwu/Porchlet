#!/usr/bin/env bash
# Self-test for locked-must-fail.sh (ADR 0049): a locked test must fail, as a test. It must fail a
# locked gate self-test that passes and one that crashes instead of failing, pass one that fails a
# test, and, for the database mode, fail a locked pgTAP file that passes, errors, or did not run,
# and pass one that fails. Runs in a temporary directory with a stub `npx`.
set -euo pipefail

script=$(cd "$(dirname "$0")" && pwd)/locked-must-fail.sh
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
fail=0

expect() { # expect <pass|fail> <description> <dir> <mode>
  local want=$1 what=$2
  if (cd "$3" && "$script" "$4" >/dev/null 2>&1); then got=pass; else got=fail; fi
  if [ "$got" = "$want" ]; then echo "ok   $what"; else echo "FAIL $what: expected $want, got $got"; fail=1; fi
}

mk() { # mk <name> <test file name> <content>: a repo with scripts/ci/locked/x/<file>
  mkdir -p "$tmp/$1/scripts/ci/locked/x"
  printf '%s\n' "$3" >"$tmp/$1/scripts/ci/locked/x/$2"
}
unit() { # unit <n>: a unittest file whose one test passes for 1 and fails for anything else
  printf 'import unittest\nclass T(unittest.TestCase):\n    def test_it(self): self.assertEqual(1, %s)\nif __name__ == "__main__": unittest.main()' "$1"
}

mk passing test_a.py "$(unit 1)"
expect fail "a locked script test that passes fails the job" "$tmp/passing" scripts
mk failing test_a.py "$(unit 2)"
expect pass "a locked script test that fails a test passes the job" "$tmp/failing" scripts
mk crashing test_a.py 'this is not python('
expect fail "a locked script test that crashes (not a failed test) fails the job" "$tmp/crashing" scripts
mkdir -p "$tmp/none"
expect pass "no locked script tests passes" "$tmp/none" scripts
expect fail "an unknown mode fails" "$tmp/none" nonsense

# Shell mode: a locked shell test must exit non-zero after printing a "FAIL ..." line.
mksh() { # mksh <name> <script body>
  mkdir -p "$tmp/$1/scripts/ci/locked/x"
  printf '%s\n' "$2" >"$tmp/$1/scripts/ci/locked/x/test-x.sh"
}
mksh shpass 'echo "ok   it works"'
expect fail "a locked shell test that passes fails the job" "$tmp/shpass" shell
mksh shfail 'echo "FAIL script does not exist"; exit 1'
expect pass "a locked shell test that fails a check passes the job" "$tmp/shfail" shell
mksh shcrash 'nosuchcommand_xyz'
expect fail "a locked shell test that crashes (no FAIL line) fails the job" "$tmp/shcrash" shell
expect pass "no locked shell tests passes" "$tmp/none" shell

# Database mode: a stub npx prints what pg_prove prints for the file named in $STUB_LINE.
mkdir -p "$tmp/bin"
cat >"$tmp/bin/npx" <<'STUB'
#!/usr/bin/env bash
printf '%s\n' "$STUB_OUT"
STUB
chmod +x "$tmp/bin/npx"
db() { # db <name> <stub output>
  mkdir -p "$tmp/$1/supabase/tests/locked"
  : >"$tmp/$1/supabase/tests/locked/150_x.test.sql"
  STUB_OUT=$2
  export STUB_OUT
}
PATH="$tmp/bin:$PATH"
db dbpass '/r/supabase/tests/locked/150_x.test.sql .. ok'
expect fail "a locked pgTAP file that passes fails the job" "$tmp/dbpass" db
db dbfail '/r/supabase/tests/locked/150_x.test.sql .. 
Failed 2/5 subtests'
expect pass "a locked pgTAP file that fails subtests passes the job" "$tmp/dbfail" db
db dbnorun 'something else ran'
expect fail "a locked pgTAP file that did not run fails the job" "$tmp/dbnorun" db
db dberror '/r/supabase/tests/locked/150_x.test.sql .. 
Dubious, test returned 3'
expect fail "a locked pgTAP file that errors instead of failing a test fails the job" "$tmp/dberror" db

exit "$fail"
