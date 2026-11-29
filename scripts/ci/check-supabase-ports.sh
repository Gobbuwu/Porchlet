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
# The ports come from every uncommented `port = ...` or `<name>_port = ...` line in
# supabase/config.toml. A value that isn't a plain number (such as "env(...)") fails, since the
# check can't know the port it stands for. On Linux, /proc must be readable: without it the check
# fails instead of passing unchecked.
# Usage: scripts/ci/check-supabase-ports.sh [config.toml]   (reads /proc only, no sudo)
set -euo pipefail

config=${1:-supabase/config.toml}
[ -f "$config" ] || { echo "FAIL: $config not found"; exit 1; }

fail=0
ports=()
# Every port key, whatever its value: a line the number pattern below can't read fails rather
# than being left out (ADR 0030).
while IFS= read -r line; do
  value=$(sed -E 's/^[^=]*=[[:space:]]*//; s/[[:space:]]*(#.*)?$//' <<<"$line")
  if [[ $value =~ ^[0-9]+$ ]]; then
    ports+=("$((10#$value))")
  else
    echo "FAIL: can't read the port in '$line' ($config); write it as a plain number (ADR 0030)"
    fail=1
  fi
done < <(grep -E '^[[:space:]]*([a-z0-9_]+_)?port[[:space:]]*=' "$config" || true)
[ "${#ports[@]}" -gt 0 ] || [ "$fail" = 1 ] || { echo "FAIL: no ports found in $config"; exit 1; }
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
  echo "FAIL: port $port is already in use ($file, TCP state $state), so supabase start can't bind it; free it first (a local stack that is still running: npx supabase stop)"
  fail=1
done <<<"$sockets"
exit "$fail"
