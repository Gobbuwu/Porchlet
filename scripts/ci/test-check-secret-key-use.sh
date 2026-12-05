#!/usr/bin/env bash
# Self-test for check-secret-key-use.sh (ADR 0005): it must pass a tree where only
# lib/supabase/admin.ts holds the key and only the two allowed files import it, and fail each way a
# tree can break that rule: the key or the admin API elsewhere, another importer, a module without
# `import "server-only"`, a missing module, a missing allowed importer.
set -euo pipefail

script=$(cd "$(dirname "$0")" && pwd)/check-secret-key-use.sh
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
fail=0

expect() { # expect <pass|fail> <description> <dir>
  local want=$1 what=$2
  if "$script" "$3" >/dev/null 2>&1; then got=pass; else got=fail; fi
  if [ "$got" = "$want" ]; then echo "ok   $what"; else echo "FAIL $what: expected $want, got $got"; fail=1; fi
}

tree() { # tree <name>: a passing tree under $tmp/<name>
  local d=$tmp/$1
  mkdir -p "$d/lib/supabase" "$d/app/w" "$d/app/files/[id]"
  printf 'import "server-only";\nconst key = process.env.SUPABASE_SECRET_KEY;\n' >"$d/lib/supabase/admin.ts"
  printf 'import { x } from "@/lib/supabase/admin";\n' >"$d/app/w/actions.ts"
  printf 'import { x } from "@/lib/supabase/admin";\n' >"$d/app/files/[id]/route.ts"
  echo "export const a = 1;" >"$d/app/page.tsx"
}

tree good
expect pass "a tree that follows the rule passes" "$tmp/good"

tree key
echo 'const k = process.env.SUPABASE_SECRET_KEY;' >"$tmp/key/app/page.tsx"
expect fail "the key's variable name outside admin.ts fails" "$tmp/key"

tree prefix
echo 'const k = "sb_secret_abc";' >"$tmp/prefix/app/page.tsx"
expect fail "the sb_secret_ prefix outside admin.ts fails" "$tmp/prefix"

tree adminapi
echo 'await supabase.auth.admin.listUsers();' >"$tmp/adminapi/app/page.tsx"
expect fail "the admin API outside admin.ts fails" "$tmp/adminapi"

tree importer
echo 'import { x } from "@/lib/supabase/admin";' >"$tmp/importer/app/page.tsx"
expect fail "an importer that is not allowed fails" "$tmp/importer"

tree noserver
printf 'const key = process.env.SUPABASE_SECRET_KEY;\n' >"$tmp/noserver/lib/supabase/admin.ts"
expect fail "admin.ts without import \"server-only\" fails" "$tmp/noserver"

tree nomodule
rm "$tmp/nomodule/lib/supabase/admin.ts"
expect fail "a missing admin.ts fails" "$tmp/nomodule"

tree noimporter
rm "$tmp/noimporter/app/w/actions.ts"
expect fail "a missing allowed importer fails" "$tmp/noimporter"

exit "$fail"
