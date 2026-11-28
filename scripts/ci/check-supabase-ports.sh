#!/usr/bin/env bash
# Fails if a host port of the local Supabase stack lies inside Linux's ephemeral port range, and
# lists any of them already in use (ADR 0030). The kernel gives outgoing connections a local port
# from that range (/proc/sys/net/ipv4/ip_local_port_range, 32768-60999 by default and on GitHub's
# runners), so a configured port inside it can be taken before Docker binds it: "failed to bind host
# port ... address already in use" (54322 in PR 34's CI run, 54324 on main at 9489000). Reserving the
# ports (ADR 0028) doesn't help with a connection opened before the reservation, so the ports now
# sit below the range (2432x), where no automatic pick lands, and this check keeps it that way: a
# port added later inside the range fails here, before `supabase start`.
#
# The ports come from every uncommented `*port = N` line in supabase/config.toml.
# Usage: scripts/ci/check-supabase-ports.sh [config.toml]   (Linux; reads /proc only, no sudo)
set -euo pipefail

config=${1:-supabase/config.toml}
[ -f "$config" ] || { echo "FAIL: $config not found"; exit 1; }

mapfile -t ports < <(sed -nE 's/^[[:space:]]*[a-z_]*port[[:space:]]*=[[:space:]]*([0-9]+)[[:space:]]*(#.*)?$/\1/p' "$config" | sort -un)
[ "${#ports[@]}" -gt 0 ] || { echo "FAIL: no ports found in $config"; exit 1; }

range_file=/proc/sys/net/ipv4/ip_local_port_range
# macOS and Windows hand out 49152-65535, above every configured port, so only Linux needs checking.
[ -r "$range_file" ] || { echo "Skipped: $range_file not found (the check is for Linux)"; exit 0; }
read -r low high < "$range_file"
echo "Ports in $config: ${ports[*]}"
echo "Ephemeral range: $low-$high"
fail=0
for p in "${ports[@]}"; do
  if [ "$p" -ge "$low" ] && [ "$p" -le "$high" ]; then
    echo "FAIL: port $p is inside the ephemeral range, so an outgoing connection can take it first; choose one below $low (ADR 0030)"
    fail=1
  fi
done

# A port already held makes `supabase start` fail later; name it here so the log has the cause.
# Read /proc/net/tcp{,6} (local address is column 2, port in hex; state is column 4) so no extra
# tool is needed. TIME_WAIT (06) doesn't block Docker's listener, so it's only noted.
while read -r file port state; do
  [ -n "$file" ] || continue
  if [ "$state" = 06 ]; then
    echo "Note: port $port in TIME_WAIT ($file), which doesn't block a listener"
  else
    echo "::warning::Supabase port $port already in use before supabase start ($file, TCP state $state)"
  fi
done < <(awk -v list="${ports[*]}" 'BEGIN { n = split(list, a, " "); for (i = 1; i <= n; i++) want[sprintf("%04X", a[i])] = a[i] }
  FNR > 1 { split($2, l, ":"); if (l[2] in want) print FILENAME, want[l[2]], $4 }' /proc/net/tcp /proc/net/tcp6 2>/dev/null || true)
exit "$fail"
