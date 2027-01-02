#!/usr/bin/env bash
# The SiegeKit run against a LOCAL copy of Porchlet (docs/siegekit-schedule.md). Linux or WSL, from a
# Porchlet checkout:
#   scripts/siegekit/run.sh prepare   no questions: builds SiegeKit, starts the stack and the app, runs
#       the repository checks and the web checks that change nothing. Checks whose tool image is missing
#       are skipped
#   scripts/siegekit/run.sh confirm   run it YOURSELF in a terminal, after prepare. SiegeKit asks you to
#       type "write test files", "test accounts", "change test data" and "yes", and whether it may
#       download its tool images. Nobody else answers
# SK_REV picks another SiegeKit branch, tag or full commit id.
# Output: $OUT (default ~/siegekit-run). Share $OUT/summary-*.txt and the report folders. $OUT/private
# holds live session cookies, a password, A's recording and a backup of .env.local: never share it.
# It replaces .env.local (restored at the end), rebuilds the local database in prepare, and makes a
# throwaway account the local stack's instance admin.
set -euo pipefail
mode=${1:-}
case "$mode" in prepare | confirm) ;; *) echo "usage: $0 prepare|confirm" >&2; exit 2 ;; esac
SK_REV=${SK_REV:-04b84226c84928368a66f2582c0000739b7faf46} # v1.0.0
OUT=${OUT:-$HOME/siegekit-run}
SK_DIR=$OUT/siegekit-source
SK=$OUT/siegekit
# shellcheck source=/dev/null # the runner's own optional environment file
[ -f "$HOME/env.sh" ] && . "$HOME/env.sh"
cd "$(git rev-parse --show-toplevel)"
if ! { [ -f supabase/config.toml ] && grep -q '"porchlet"' package.json; }; then echo "run this from a Porchlet checkout" >&2; exit 1; fi
need=""; for t in docker jq psql git go node npx curl openssl; do command -v $t >/dev/null || need="$need $t"; done
[ -z "$need" ] || { echo "missing:$need" >&2; exit 1; }
docker info >/dev/null 2>&1 || { echo "Docker is not running" >&2; exit 1; }
if [ "$mode" = confirm ]; then
  [ -t 0 ] || { echo "confirm needs a person at a terminal" >&2; exit 1; }
  [ -x "$SK" ] || { echo "run prepare first" >&2; exit 1; }
fi
mkdir -p "$OUT/private"; chmod 700 "$OUT/private"
: > "$OUT/summary-$mode.txt"
say() { echo "$*" | tee -a "$OUT/summary-$mode.txt"; }

if [ "$mode" = prepare ]; then
  [ -d "$SK_DIR/.git" ] || git clone -q https://github.com/Gobbuwu/SiegeKit.git "$SK_DIR"
  git -C "$SK_DIR" fetch -q origin "$SK_REV"
  git -C "$SK_DIR" -c advice.detachedHead=false checkout -q --detach FETCH_HEAD
  go_v=$(grep -m1 -oP 'GO_VERSION:\s*"?\K[0-9.]+' "$SK_DIR/.github/workflows/ci.yml")
  (cd "$SK_DIR" && GOTOOLCHAIN="go$go_v" CGO_ENABLED=0 go build -trimpath -o "$SK" ./cmd/siegekit)
fi
say "== SiegeKit run ($mode) $(date -u +%FT%TZ) on $(uname -srm); Porchlet $(git rev-parse HEAD), SiegeKit $(git -C "$SK_DIR" rev-parse HEAD), $(docker --version)"

scan() { # name, then siegekit scan arguments
  local name=$1 code=0; shift
  rm -rf "${OUT:?}/$name" # an older report must not pass for this run's
  [ "$mode" = confirm ] || set -- --no-install "$@"
  "$SK" scan --no-save --fail-on info --report-dir "$OUT/$name" "$@" || code=$?
  say "-- $name: exit $code"
  [ -f "$OUT/$name/report.json" ] || { say "no report written"; return; }
  jq -r '.plugins[] | select(.status != "skipped") | "\(.id): \(.status), \(.findings) finding(s) \(.result // .reason // "")"' "$OUT/$name/report.json" | tee -a "$OUT/summary-$mode.txt"
  jq -r '.findings[] | "\(.severity)\t\(.ruleId)\t\(.title)"' "$OUT/$name/report.json" | sort | uniq -c | tee -a "$OUT/summary-$mode.txt"
}

npm ci --no-audit --no-fund >/dev/null
npx supabase start -x realtime,imgproxy,postgres-meta,studio,edge-runtime,logflare,vector,supavisor >/dev/null
status=$(npx supabase status -o json)
local_url=$(jq -er '.API_URL' <<<"$status")
grep -Eq '^http://(127\.0\.0\.1|localhost):' <<<"$local_url" || { echo "not a local stack" >&2; exit 1; }
# A stack left from an earlier run may lack newer migrations.
[ "$mode" != prepare ] || npx supabase db reset --local >/dev/null 2>"$OUT/reset.log"
local_key=$(jq -er '.PUBLISHABLE_KEY' <<<"$status")
db_url=$(jq -er '.DB_URL' <<<"$status")

BACKUP="$OUT/private/env.local.before"
rm -f "$BACKUP"; [ ! -f .env.local ] || cp -p .env.local "$BACKUP"
APP=
cleanup() {
  [ -z "$APP" ] || kill -- "-$APP" 2>/dev/null || true
  if [ -f "$BACKUP" ]; then cp -p "$BACKUP" .env.local && rm -f "$BACKUP"; fi
}
trap cleanup EXIT
scripts/e2e/write-env.sh
scripts/e2e/make-admin.sh
# Without the lock, /setup answers and the setup-page check reports it.
psql "$db_url" -X -q -v ON_ERROR_STOP=1 -c "update private.instance set setup_completed_at = coalesce(setup_completed_at, now())"
if curl -s -o /dev/null http://127.0.0.1:3000/; then echo "something already listens on port 3000: stop it first" >&2; exit 1; fi
npm run build >/dev/null
setsid npx next start -H 127.0.0.1 -p 3000 > "$OUT/next.log" 2>&1 &
APP=$!
for _ in $(seq 60); do curl -sf -o /dev/null http://127.0.0.1:3000/api/health && break; sleep 1; done
curl -sf -o /dev/null http://127.0.0.1:3000/api/health || { echo "the app did not become healthy; see $OUT/next.log" >&2; exit 1; }
SITE=http://127.0.0.1:3000

# confirm repeats these: only a person can agree to download the tool images that prepare then lacked.
# A clean copy, so build output and .env.local are not what gets scanned.
clean=$(mktemp -d); git clone -q . "$clean/porchlet"
scan repo "$clean/porchlet"
rm -rf "$clean"
SIEGEKIT_SUPABASE_KEY="$local_key" scan web --profile quick --backend-url "$local_url" --source . "$SITE/"
if [ "$mode" = prepare ]; then
  say "Prepared. Now run, yourself, in this terminal: scripts/siegekit/run.sh confirm"
  exit 0
fi

echo "== storage: type what SiegeKit asks for"
SIEGEKIT_SUPABASE_KEY="$local_key" scan storage --only storage-write --storage-url "$local_url" --source . "$SITE/"

echo "== recording account A"
[ -n "${PW_CHROMIUM_PATH:-}" ] || npx playwright install chromium >/dev/null
SK_OUT="$OUT/private" npx playwright test -c scripts/siegekit/playwright.config.ts
har="$OUT/private/a.har"; a=$(jq -er .a "$OUT/private/accounts.json")

# Ground truth for the write replay: every row of the app's tables, before and after.
rows() {
  psql "$db_url" -X -At -v ON_ERROR_STOP=1 <<'SQL'
select format('select %L || '' '' || t::text from %I.%I t order by t::text', schemaname || '.' || tablename, schemaname, tablename)
from pg_tables where schemaname in ('public', 'private', 'storage') and tablename not like 'rate\_limit%' and tablename <> 'migrations'
order by 1 \gexec
SQL
}
echo "== access: type what SiegeKit asks for"
rows > "$OUT/private/rows.before"
SIEGEKIT_SESSION_B=$(cat "$OUT/private/session-b.txt") SIEGEKIT_SESSION_C=$(cat "$OUT/private/session-c.txt") \
  scan access --only access-control,access-control-write --har "$har" --har-user "$a" --replay-writes "$SITE/"
rows > "$OUT/private/rows.after"
if diff "$OUT/private/rows.before" "$OUT/private/rows.after" > "$OUT/private/rows.diff"; then
  say "ground truth: no row changed ($(wc -l < "$OUT/private/rows.before") rows)"
else
  say "ground truth: $(grep -c '^[<>]' "$OUT/private/rows.diff") changed rows:"
  # Tables and counts only: the rows hold addresses and hashes.
  grep '^[<>]' "$OUT/private/rows.diff" | awk '{print $1, $2}' | sort | uniq -c | tee -a "$OUT/summary-$mode.txt"
fi

echo "== limits: type what SiegeKit asks for"
SIEGEKIT_LOGIN_PASSWORD=$(jq -er .password "$OUT/private/login.json") SIEGEKIT_SESSION_CODE=$(cat "$OUT/private/session-code.txt") \
  scan limits --only login-throttle,login-spray,reset-limit,signup-limit,code-limit \
  --login-page "$SITE/login" --login-user "$(jq -er .email "$OUT/private/login.json")" --login-body 'email={user}&password={password}' \
  --reset-page "$SITE/forgot" --reset-body "email=$(jq -er .email "$OUT/private/login.json" | sed 's/@/%40/')" \
  --signup-page "$SITE/signup" --signup-body 'email={new}%40example.com' \
  --code-page "$SITE/mfa" --code-body 'code={wrong}' --mail-catcher http://127.0.0.1:24324 "$SITE/"

echo "== attack scan (about 30 minutes): type what SiegeKit asks for"
scan attack --only zap-active,nuclei-intrusive,nuclei-default-login --har "$har" "$SITE/"
say "Done. Summary: $OUT/summary-confirm.txt"
