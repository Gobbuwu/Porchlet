# 0032. The Supabase port check fails closed

- Status: Accepted (2026-11-29). Amends [ADR 0030](0030-supabase-ports-below-ephemeral-range.md), which keeps its decision (ports below the ephemeral range).

## Context

`/code-review` of PR 38 at M2's close ([M2.md section 18](../milestones/M2.md#18-full-project-check-1-and-m2-close)) found three ways `scripts/ci/check-supabase-ports.sh` could pass without checking: it skipped with exit 0 whenever the range file was unreadable, meant for macOS but also true on Linux with `/proc/sys` hidden; a port already in use was only a warning, so `supabase start` failed later; and a port line its pattern couldn't read (`env(...)`, a hex number, or a key with a digit such as `pop3_port`, which is commented out in `config.toml` today) was left out of the list. All three are one class: something the check can't read, or a result it doesn't act on, ends as a pass.

The old script also said TIME_WAIT "doesn't block a listener". Measured on 2026-11-29 (cloud container, Linux 6.18.44, Docker 29.9.3, Python 3.13 sockets): with a TIME_WAIT left by a socket without `SO_REUSEADDR`, `docker run -p 24330:80` failed with `failed to bind host port 0.0.0.0:24330/tcp: address already in use`, as it did for an established connection; with a TIME_WAIT from a socket with `SO_REUSEADDR`, Docker bound the port. The TIME_WAITs disappeared after 61.2 s, and the port could then be bound.

## Decision

The check fails, with a message naming the cause, when:

- a `port` or `<name>_port` key in `supabase/config.toml` (bare, dotted or quoted, or inside an inline table) doesn't hold a plain decimal number from 1 to 65535. A remote port such as `[auth.email.smtp]`'s (commented out today) is checked too: skipping it would narrow the check, and checking it can only fail, so a remote port written as `env(...)` needs a change here first;
- on Linux, `/proc/sys/net/ipv4/ip_local_port_range` or `/proc/net/tcp` can't be read, or reads empty (Docker masks a path with `/dev/null`). `/proc/net/tcp6` is read when it exists (it is absent when IPv6 is off);
- a configured port is inside the ephemeral range (unchanged);
- a socket holds a configured port in any state other than TIME_WAIT;
- a TIME_WAIT on a configured port is still there after 75 s. The check waits for TIME_WAIT, since it can block Docker's bind but ends by itself (61 s measured). When another port already fails, a TIME_WAIT is only noted.

Other systems skip the `/proc` part and exit with the result of the `config.toml` part.

| Option | Cost | Coverage |
|---|---|---|
| **Fail closed, wait out TIME_WAIT (chosen)** | Up to 75 s more when a TIME_WAIT sits on a port (none expected in CI, where nothing uses 2432x before the stack); a local run with the stack still up fails until `npx supabase stop` | Every case above ends in a named failure before `supabase start` |
| Fail on TIME_WAIT too, without waiting | None in time | Also fails for a TIME_WAIT that doesn't block Docker (closed socket had `SO_REUSEADDR`, measured) |
| Keep the in-use check a warning | None | `supabase start` fails a step later; the cause is only in the warning |

## Consequences

- Measured with the script itself on 2026-11-29 (same container): the config, each of the cases above and the TIME_WAIT wait (60 s, then the listener bind on 24324 worked); results in M2.md section 19.
