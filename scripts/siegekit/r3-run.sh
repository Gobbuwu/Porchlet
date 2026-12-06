#!/usr/bin/env bash
# SiegeKit R3 (M3, docs/milestones/M3.md section 5). Linux or WSL, from a Porchlet checkout:
#   scripts/siegekit/r3-run.sh prepare   no questions: repo checks, local stack, app, backend-live
#   scripts/siegekit/r3-run.sh access    as confirm, from the access checks on (after a failed record step)
#   scripts/siegekit/r3-run.sh confirm   run it YOURSELF in a terminal: SiegeKit asks you to type
#       "write test files", "test accounts" and "change test data", then, for the hosted
#       porchlet-test bucket, "write test files" again and the host name. Nobody else types them.
# confirm needs HOSTED_URL and HOSTED_KEY (the throwaway project's URL and PUBLISHABLE key; public
# by design), or it skips the hosted part. Never point it at a project with real data.
# Output: $OUT (default ~/r3/out). $OUT/private holds live session cookies, A's HAR and a backup of
# .env.local: never share it. It replaces .env.local (restored at the end) and makes a throwaway
# account the local stack's instance admin.
set -euo pipefail
mode=${1:-}
# access: resume confirm at the access checks (skips trivy and storage-write).
case "$mode" in prepare | confirm | access) ;; *) echo "usage: $0 prepare|confirm|access" >&2; exit 2 ;; esac
SK_DIR=${SK_DIR:-$HOME/r3/siegekit}
OUT=${OUT:-$HOME/r3/out}
# shellcheck source=/dev/null # the runner's own optional environment file
[ -f "$HOME/env.sh" ] && . "$HOME/env.sh"
cd "$(git rev-parse --show-toplevel)"
if ! { [ -f supabase/config.toml ] && grep -q '"porchlet"' package.json; }; then echo "run this from a Porchlet checkout" >&2; exit 1; fi
mkdir -p "$OUT/private"; chmod 700 "$OUT/private"
exec > >(tee -a "$OUT/run-$mode.log") 2>&1
echo "== SiegeKit R3 $mode $(date -u +%FT%TZ) on $(uname -srm); Porchlet $(git rev-parse --short HEAD)"

[ -d "$SK_DIR/.git" ] || git clone -q https://github.com/Gobbuwu/SiegeKit.git "$SK_DIR"
if [ "$mode" = prepare ]; then
  git -C "$SK_DIR" fetch -q origin main
  git -C "$SK_DIR" -c advice.detachedHead=false checkout -q "${SK_REV:-origin/main}"
  go_v=$(grep -m1 -oP 'GO_VERSION:\s*"?\K[0-9.]+' "$SK_DIR/.github/workflows/ci.yml")
  (cd "$SK_DIR" && GOTOOLCHAIN="go$go_v" CGO_ENABLED=0 go build -trimpath -o "$OUT/siegekit" ./cmd/siegekit)
fi
echo "SiegeKit $(git -C "$SK_DIR" rev-parse HEAD)"
SK="$OUT/siegekit"

summary() { # report dir
  [ -f "$1/report.json" ] || { echo "$1: no report written"; return; }
  echo "-- ${1#"$OUT"/}"
  jq -r '.plugins[] | "\(.id): \(.status), \(.findings) finding(s) \(.reason // "")"' "$1/report.json"
  jq -r '.findings[] | "\(.severity)\t\(.ruleId)\t\(.title)"' "$1/report.json" | sort | uniq -c
}
scan() { # name, then siegekit scan arguments
  local name=$1; shift
  set +e; "$SK" scan --no-save --fail-on info --report-dir "$OUT/$name" "$@"; echo "siegekit $name exit $?"; set -e
  summary "$OUT/$name" | tee -a "$OUT/summary-$mode.txt"
}
: > "$OUT/summary-$mode.txt"

npm ci --no-audit --no-fund >/dev/null 2>"$OUT/npm.log"
npx supabase start -x realtime,imgproxy,postgres-meta,studio,edge-runtime,logflare,vector,supavisor >/dev/null
# A stack left from an earlier run lacks the newer migrations: rebuild the LOCAL database.
[ "$mode" != prepare ] || npx supabase db reset --local >/dev/null 2>"$OUT/reset.log"
status=$(npx supabase status -o json)
local_url=$(jq -er '.API_URL' <<<"$status")
grep -Eq '^http://(127\.0\.0\.1|localhost):' <<<"$local_url" || { echo "not a local stack" >&2; exit 1; }
local_key=$(jq -er '.PUBLISHABLE_KEY' <<<"$status")
db_url=$(jq -er '.DB_URL' <<<"$status")

BACKUP="$OUT/private/env.local.before-r3"
rm -f "$BACKUP"; [ -f .env.local ] && cp -p .env.local "$BACKUP"
APP=
stop_app() { [ -z "$APP" ] || { kill -- "-$APP" 2>/dev/null || true; wait "$APP" 2>/dev/null || true; APP=; }; }
cleanup() { stop_app; if [ -f "$BACKUP" ]; then cp -p "$BACKUP" .env.local && rm -f "$BACKUP"; fi; }
trap cleanup EXIT
start_app() {
  if curl -s -o /dev/null http://127.0.0.1:3000/; then echo "something already listens on port 3000: stop it first" >&2; exit 1; fi
  npm run build >/dev/null
  setsid npx next start -H 127.0.0.1 -p 3000 > "$OUT/next.log" 2>&1 &
  APP=$!
  for _ in $(seq 60); do curl -s -o /dev/null http://127.0.0.1:3000/ && return; sleep 1; done
  echo "the app did not start; see $OUT/next.log" >&2; exit 1
}
scripts/e2e/write-env.sh
scripts/e2e/make-admin.sh
start_app

if [ "$mode" = prepare ]; then
  # Repo checks run on a clean copy, so build output and .env.local are not what gets scanned.
  clean=$(mktemp -d); git clone -q . "$clean/porchlet"
  scan repo --only gitleaks,gitleaks-history,dotenv-gitignore,weak-passwords,backend-rules,trivy "$clean/porchlet"
  rm -rf "$clean"
  SIEGEKIT_SUPABASE_KEY="$local_key" scan backend-live --only backend-live --backend-url "$local_url" --source . http://127.0.0.1:3000/
  echo "Prepared. Now run, yourself, in this terminal: scripts/siegekit/r3-run.sh confirm"
  exit 0
fi

if [ "$mode" = confirm ]; then
  # trivy needs an image download: SiegeKit asks here if it is not installed yet.
  clean=$(mktemp -d); git clone -q . "$clean/porchlet"
  scan trivy --only trivy "$clean/porchlet"
  rm -rf "$clean"

  echo "== local: storage-write"
  SIEGEKIT_SUPABASE_KEY="$local_key" scan storage-local --only storage-write --storage-url "$local_url" --source . http://127.0.0.1:3000/
fi

echo "== local: record account A, then access-control and access-control-write"
npx playwright install chromium >/dev/null
R3_OUT="$OUT/private" npx playwright test -c scripts/siegekit/r3.playwright.config.ts
cp "$OUT/private/accounts.json" "$OUT/accounts.json"
export SIEGEKIT_SESSION_B SIEGEKIT_SESSION_C
SIEGEKIT_SESSION_B=$(cat "$OUT/private/session-b.txt"); SIEGEKIT_SESSION_C=$(cat "$OUT/private/session-c.txt")
# Ground truth for the write replay: every row of the app's tables, before and after.
rows() {
  psql "$db_url" -At -v ON_ERROR_STOP=1 <<'SQL'
select format('select %L || '' '' || t::text from %I.%I t order by t::text', schemaname || '.' || tablename, schemaname, tablename)
from pg_tables where schemaname in ('public', 'private', 'storage') and tablename not like 'rate\_limit%' and tablename <> 'migrations'
order by 1 \gexec
SQL
}
rows > "$OUT/private/rows.before"
scan access --only access-control,access-control-write --har "$OUT/private/a.har" \
  --har-user "$(jq -r .a "$OUT/accounts.json")" --replay-writes http://127.0.0.1:3000/
rows > "$OUT/private/rows.after"
if diff "$OUT/private/rows.before" "$OUT/private/rows.after" > "$OUT/private/rows.diff"; then
  echo "ground truth: no row changed ($(wc -l < "$OUT/private/rows.before") rows)" | tee -a "$OUT/summary-$mode.txt"
else
  echo "ground truth: ROWS CHANGED, $(grep -c '^[<>]' "$OUT/private/rows.diff") diff lines in $OUT/private/rows.diff" | tee -a "$OUT/summary-$mode.txt"
fi
unset SIEGEKIT_SESSION_B SIEGEKIT_SESSION_C

if [ -n "${HOSTED_URL:-}" ] && [ -n "${HOSTED_KEY:-}" ]; then
  echo "== hosted: storage-write against $HOSTED_URL"
  case "$HOSTED_KEY" in sb_publishable_*) ;; *) echo "HOSTED_KEY must be a publishable key" >&2; exit 1 ;; esac
  stop_app
  rm -f .env.local
  export NEXT_PUBLIC_SUPABASE_URL="$HOSTED_URL" NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY="$HOSTED_KEY" SITE_URL=http://127.0.0.1:3000
  start_app
  SIEGEKIT_SUPABASE_KEY="$HOSTED_KEY" scan storage-hosted --only storage-write --storage-url "$HOSTED_URL" --source . http://127.0.0.1:3000/
else
  echo "hosted part skipped: set HOSTED_URL and HOSTED_KEY" | tee -a "$OUT/summary-$mode.txt"
fi
echo "Done. Summary: $OUT/summary-$mode.txt"
