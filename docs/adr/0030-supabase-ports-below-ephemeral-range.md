# 0030. The local Supabase ports sit below the ephemeral port range

- Status: Accepted (2026-11-28, Gobbu chose it at 23:09 UTC after main's CI run 46198143917 at 9489000). Supersedes [ADR 0028](0028-reserve-supabase-ports-in-ci.md). The check is amended by [ADR 0032](0032-port-check-fails-closed.md): a port already in use now fails it.

## Context

ADR 0028 reserved the local Supabase host ports (54320-54329) with `net.ipv4.ip_local_reserved_ports` as the first step after checkout, so that no outgoing connection on the runner could take one before Docker binds it. It recorded the gap: a socket opened before the step still holds its port.

That gap hit main. In CI run 46198143917 (push of 9489000, 2026-11-28, ubuntu-24.04), E2E (chromium) stopped at `supabase start`: `failed to bind host port for 0.0.0.0:54324:172.18.0.5:8025/tcp: address already in use`. The reservation step had already logged `Supabase port 54324 already in use before supabase start (/proc/net/tcp, TCP state 01)`, so an established connection opened before the job's first step after checkout held Mailpit's port. Every other job in the run passed, and GitHub's CodeQL page showed "workflow runs failing" only because the run failed. The process holding the port wasn't recorded (unverified: the runner agent or checkout).

The kernel picks the local port of an outgoing connection only inside `net.ipv4.ip_local_port_range` (32768-60999 by default and on GitHub's runners). Measured on 2026-11-28 in a separate network namespace (cloud container, Linux 6.18, Python 3.13 sockets): with the range set to 24325-24339, fifteen connections took exactly 24325-24339 and the sixteenth failed with `EADDRNOTAVAIL`, none below 24325; with the default range, forty connections took ports 51980-52316. A port below the range is never handed out automatically, however early a connection opens.

## Decision

The local stack's host ports move from 5432x to 2432x (24320 shadow database, 24321 API, 24322 database, 24323 Studio, 24324 Mailpit, 24327 analytics, 24329 pooler; the edge runtime's inspector stays on 8083). `scripts/ci/check-supabase-ports.sh` replaces the reservation script: it fails if any port in `supabase/config.toml` lies inside the runner's ephemeral range, so a port added later can't bring the failure back, and it still names any port already in use.

| Option | Cost | Coverage |
|---|---|---|
| **Ports below the ephemeral range, checked in CI (chosen)** | One-time change of the local ports in about ten files; developers with a running stack restart it and rerun `scripts/e2e/write-env.sh` | Every job and every local Linux setup, including connections opened before any step. Below the Windows and macOS default range (49152-65535) too |
| Keep the reservation, wait for a held port and log its owner | A loop in the script | Fails again when the holder is long-lived (not measured which process held 54324) |
| Reserve the ports (ADR 0028) | One step per job | Misses connections opened before the step: failed on main at 9489000 |

## Consequences

- Local setups that ran the stack before this change: `npx supabase stop`, pull, `npx supabase start`, then `scripts/e2e/write-env.sh` (it reads the new URLs from `supabase status`).
- Unverified: Windows can exclude port ranges for Hyper-V or WinNAT outside its ephemeral range (`netsh int ipv4 show excludedportrange protocol=tcp` lists them); a clash there shows the same Docker error.
