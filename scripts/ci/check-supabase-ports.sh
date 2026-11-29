#!/usr/bin/env bash
# Fails if a host port of the local Supabase stack lies inside Linux's ephemeral port range, or is
# already in use (ADR 0030, ADR 0032). The kernel gives outgoing connections a local port from that
# range (/proc/sys/net/ipv4/ip_local_port_range, 32768-60999 by default and on GitHub's runners),
# so a configured port inside it can be taken before Docker binds it: "failed to bind host port ...
# address already in use" (54322 in PR 34's CI run, 54324 on main at 9489000). Reserving the ports
# (ADR 0028) doesn't help with a connection opened before the reservation, so the ports now sit
# below the range (2432x), where no automatic pick lands, and this check keeps it that way: a port
# added later inside the range fails here, before `supabase start`.
#
# The ports come from every uncommented `port` or `<name>_port` key in supabase/config.toml.
# A value that isn't a plain port number (such as "env(...)") fails, since the
# check can't know the port it stands for. On Linux, /proc must be readable: without it the check
# fails instead of passing unchecked.
# Usage: scripts/ci/check-supabase-ports.sh [config.toml]   (reads /proc only, no sudo)
set -euo pipefail

config=${1:-supabase/config.toml}
[ -f "$config" ] || { echo "FAIL: $config not found"; exit 1; }

fail=0
ports=()
# Every port key, whatever its value or spelling (`port`, `<name>_port`, dotted or quoted keys, in an
# inline table): a value that isn't a port number from 1 to 65535 fails rather than being left out
# (ADR 0032). Remote ports (`[auth.email.smtp]`) are checked too, which can only fail, never pass.
while read -r kind rest; do
  if [ "$kind" = PORT ]; then
    ports+=("$rest")
  else
    echo "FAIL: can't read the port in '$rest' ($config); write it as a plain number from 1 to 65535 (ADR 0032)"
    fail=1
  fi
done < <(awk '
  function trim(x) { gsub(/^[[:space:]]+|[[:space:]]+$/, "", x); return x }
  { line = trim($0) }
  line == "" || line ~ /^#/ { next }
  line ~ /^\[/ { section = tolower(line); gsub(/[][[:space:]"'\'']/, "", section); next }
  {
    eq = index(line, "="); if (!eq) next
    key = tolower(substr(line, 1, eq - 1)); gsub(/[[:space:]"'\'']/, "", key)
    value = trim(substr(line, eq + 1)); sub(/[[:space:]]*#.*$/, "", value)
    last = key; sub(/.*\./, "", last)
    if (last ~ /^([a-z0-9_]+_)?port$/) {
      if (value ~ /^[0-9][0-9]?[0-9]?[0-9]?[0-9]?$/ && value + 0 >= 1 && value + 0 <= 65535) print "PORT", value + 0
      else print "BAD", line
    } else if (value ~ /^\{/ && tolower(value) ~ /[{,[:space:]"'\'']([a-z0-9_]+_)?port["'\'']?[[:space:]]*=/) print "BAD", line
  }' "$config")
if [ "${#ports[@]}" = 0 ]; then
  [ "$fail" = 1 ] || echo "FAIL: no ports found in $config"
  exit 1
fi
mapfile -t ports < <(printf '%s\n' "${ports[@]}" | sort -un)

# macOS and Windows hand out 49152-65535, above every configured port, so only Linux needs checking.
if [ "$(uname -s)" != Linux ]; then
  echo "Skipped: $(uname -s) isn't Linux (the check is for Linux)"
  exit "$fail"
fi
range_file=/proc/sys/net/ipv4/ip_local_port_range
low='' high=''
if [ -r "$range_file" ]; then read -r low high < "$range_file" || true; fi
if ! [[ $low =~ ^[0-9]+$ && $high =~ ^[0-9]+$ ]]; then
  echo "FAIL: can't read the ephemeral range from $range_file on Linux"
  exit 1
fi
echo "Ports in $config: ${ports[*]}"
echo "Ephemeral range: $low-$high"
for p in "${ports[@]}"; do
  if [ "$p" -ge "$low" ] && [ "$p" -le "$high" ]; then
    echo "FAIL: port $p is inside the ephemeral range, so an outgoing connection can take it first; choose one below $low (ADR 0030)"
    fail=1
  fi
done

# A socket already bound to one of the ports makes Docker's bind fail ("address already in use"):
# on main at 9489000 an established connection (state 01) held 54324 (ADR 0030). TIME_WAIT (06)
# blocks too when the closed socket didn't set SO_REUSEADDR, but the kernel drops it by itself
# (measured: 61 s, ADR 0032), so the check waits up to 75 s for TIME_WAIT to clear and fails on
# anything else, or on a TIME_WAIT that outlasts the wait. Read /proc/net/tcp{,6} (local address
# is column 2, port in hex; state is column 4) so no extra tool is needed. tcp6 is absent only
# when IPv6 is off, so only tcp is required.
tables=(/proc/net/tcp)
[ -e /proc/net/tcp6 ] && tables+=(/proc/net/tcp6)
for t in "${tables[@]}"; do
  # A masked file (Docker masks with /dev/null) reads as empty; the real one starts with a header.
  head -n 1 "$t" 2>/dev/null | grep -q local_address || { echo "FAIL: can't read $t on Linux"; exit 1; }
done
held() {
  awk -v list="${ports[*]}" 'BEGIN { n = split(list, a, " "); for (i = 1; i <= n; i++) want[sprintf("%04X", a[i])] = a[i] }
    FNR > 1 { split($2, l, ":"); if (l[2] in want) print FILENAME, want[l[2]], $4 }' "${tables[@]}"
}
waited=0
while :; do
  sockets=$(held) || { echo "FAIL: can't read ${tables[*]}"; exit 1; }
  [ -n "$sockets" ] || break
  grep -qv ' 06$' <<<"$sockets" && break   # something other than TIME_WAIT: no point waiting
  [ "$waited" -ge 75 ] && break
  [ "$waited" = 0 ] && echo "Waiting for TIME_WAIT to clear: $(awk '{ print $2 }' <<<"$sockets" | sort -un | tr '\n' ' ')"
  sleep 1
  waited=$((waited + 1))
done
[ "$waited" -gt 0 ] && echo "Waited ${waited} s for TIME_WAIT"
while read -r file port state; do
  [ -n "$file" ] || continue
  if [ "$state" = 06 ] && [ "$waited" -lt 75 ]; then
    echo "Note: port $port in TIME_WAIT ($file), not waited for since another port already fails"
    continue
  fi
  echo "FAIL: port $port is already in use ($file, TCP state $state), so supabase start can't bind it; free it first (a local stack that is still running: npx supabase stop)"
  fail=1
done <<<"$sockets"
exit "$fail"
