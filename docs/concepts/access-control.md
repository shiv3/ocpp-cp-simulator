---
title: Access control (bind gate, Basic Auth, CORS, reverse proxies)
type: concept
summary: How the daemon decides who may reach it — loopback by default, `--unsafe-remote` or web-console Basic Auth for non-loopback binds, a bind-dependent CORS policy, the `--cors-origin` / `--trust-forwarded-headers` fixes for consoles behind a proxy, and opt-in Host allowlist, trusted proxies, TLS requirement and per-IP rate limit.
sources:
  - apps/cli/src/server/
  - docs/examples/compose-reverse-proxy-sso.yml
  - "issue #73"
  - "issue #620"
  - "issue #1166"
related:
  - ../entities/daemon.md
  - ../entities/docker-image.md
  - ../entities/cli.md
  - control-plane.md
  - scenario-format.md
  - ../sources/reverse-proxy-sso-example.md
updated: 2026-12-27
---

# Access control

## Bind gate

The default bind address is `127.0.0.1`. Exposing the [daemon](../entities/daemon.md)
beyond loopback (`--http-host 0.0.0.0`, a LAN address) requires one of:

- `--web-console-basic-auth-user/pass`, which gates static assets and the
  Socket.IO handshake while leaving health unauthenticated,
- `--unsafe-remote`, for trusted networks or deployments protected by another
  boundary (the [Docker image](../entities/docker-image.md) pins this in its
  entrypoint, unless it runs the CLI ([Running the CLI](../entities/docker-image.md#running-the-cli)), because a container intentionally binds non-loopback).

Otherwise startup fails before CORS comes into play. Pair remote exposure with
a tight `--cors-origin` allowlist when browsers can reach the daemon. CORS is
not authentication; it only limits which browser origins can make cross-site
requests.

> **Basic Auth needs TLS.** The daemon itself only speaks plain HTTP, and
> Basic Auth does not encrypt the `Authorization` header or the Socket.IO
> handshake. When a non-loopback daemon relies on
> `--web-console-basic-auth-*`, put it behind a TLS-terminating reverse proxy
> (see [Behind a reverse proxy](#behind-a-reverse-proxy-traefik-nginx-caddy-)
> and the [SSO example](../sources/reverse-proxy-sso-example.md)) and do not
> expose the plain-HTTP port beyond the proxy's network. Cleartext Basic Auth
> is acceptable only on loopback or a trusted, isolated test network.

## Basic Auth gate

`--web-console-basic-auth-user` / `--web-console-basic-auth-pass` (always
paired) enable HTTP Basic Auth on:

- static web-console assets,
- the Socket.IO handshake (`socket.handshake.auth`),
- the [MCP endpoint](../entities/mcp-endpoint.md) `POST /mcp`,
- the SOAP `ChargePointService` callback endpoint,
- `GET /metrics` when `--metrics` is on ([Daemon → Metrics](../entities/daemon.md#metrics)).

The configured health path (`/v1/healthz` by default) is always exempt.
`/metrics` is **not**: health says almost nothing and container probes need it
unprompted, while `/metrics` exposes fleet size and traffic shape.
`--metrics-no-auth` lifts the gate for that one path on a trusted network, and
for nothing else.

### Several users, and passwords out of the process list

A password given as a flag is visible to every local user in the process list.
`--web-console-basic-auth-users-file <path>` reads the users from a file:

```json
[
  { "username": "driver", "password": "...", "role": "admin" },
  { "username": "guest", "password": "...", "role": "viewer" }
]
```

Each user acts with its own role ([presets](#authorization-seam-979)), so a
program can drive the stations while people look at the same console read-only.
The file works alone or together with the
`--web-console-basic-auth-user` / `-pass` pair, whose user stays as it is. It is
read once, at the start; a file that cannot be used stops the daemon, and the
message names the entry, not its content. The passwords are in clear text: make
the file readable for the daemon's user only (mode `0600`).

### Authenticating to a protected daemon

```bash
# Daemon side: require Basic Auth for web console assets and Socket.IO
ocpp-cp-sim --daemon --http-port 9700 \
  --web-console-basic-auth-user admin --web-console-basic-auth-pass secret

# Client side: the bundled CLI sends handshake auth
ocpp-cp-sim --http-url http://127.0.0.1:9700 \
  --cp-id CP001 --send '{"command":"status"}' \
  --http-basic-auth-user admin --http-basic-auth-pass secret
```

External Socket.IO clients should pass:

```js
io("http://127.0.0.1:9700", {
  path: "/socket.io/",
  auth: { username: "admin", password: "secret" },
});
```

MCP clients send a standard `Authorization: Basic …` header
([MCP endpoint](../entities/mcp-endpoint.md)). `analyze --from-daemon` takes
its own `--http-basic-auth-user/pass` pair ([analyze](../entities/analyze.md)).

The CSMS-facing `--basic-auth-user/pass` flags are unrelated; those
authenticate the simulated CP's outgoing WebSocket to the CSMS
([Security profiles](security-profiles.md)).

## Event scopes are not an authorization boundary

`events.subscribe` accepts any scope from any connected client — `"*"`,
`"registry"`, `"config"`, `"scenario-definitions"`, `"file-reload"`,
`"transactions"`, `"summaries"`, a charge point id. Two separate facts, and
conflating them overstates the gap in one direction and understates it in the
other:

- **Delivery is by room.** A client receives what the scopes it joined deliver,
  and nothing else. A `"registry"` subscriber does not see `file-reloaded`
  pushes; a `"CP001"` subscriber does not see another charge point's. The rooms
  are a real filter and the tables in
  [Control plane](control-plane.md#event-push-and-rooms) describe what each one
  carries.
- **Choosing a room is not a privilege.** There is no per-scope check, so
  **subscribing to one scope is not a privilege distinct from subscribing to
  another**: anything the daemon pushes is available to anyone who got through
  the handshake, by asking for the scope that carries it. Redacting a field for
  `"*"` subscribers alone would only mean asking for it by name instead.

The boundary is therefore the transport, described above: loopback by default,
and Basic Auth or an explicit `--unsafe-remote` for anything else. Two
consequences worth stating, because `--watch` (#314) made them concrete:

- **Filesystem paths are on the wire.** A `file-reload` event carries the
  resolved absolute `path` of the file that changed — that is the field which
  identifies the event, and a basename would be ambiguous across connectors
  watching same-named files. It reveals the host's directory layout to any
  subscriber, which is a reason to keep the socket behind the bind gate, not a
  reason to make the event useless.
- **File _contents_ are not, and must not become so.** A parser's own message
  quotes the bytes it choked on, so a rejected reload reported with the raw
  message would put a fragment of the operator's file on the control plane.
  Both reload paths raise their own message instead — naming the file, never
  its contents. Any new error text that reaches a client is held to the same
  rule.

## CORS

The CORS policy depends on the bind address and any `--cors-origin` flags:

| Bind                          | `--cors-origin` flag                  | Effective policy                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ----------------------------- | ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Loopback (`127.0.0.1`, etc.)  | _(none)_                              | **`loopback`** — a browser `Origin` is accepted only when it is on this machine (`localhost`, `*.localhost`, `127.0.0.0/8`, `[::1]`, any port; and the desktop app's `tauri://localhost`), and every request's own `Host` must be an IP literal, `localhost` or an `--allowed-host` name. A loopback bind keeps other machines out but not the pages open in the operator's own browser, which reach `127.0.0.1` too. Callers without an `Origin` (CLI, curl, MCP clients) are unaffected. With `--trust-forwarded-headers` (a same-host reverse proxy) the policy is `same-origin`, as for a non-loopback bind. |
| Any                           | _(none)_ with `--allow-behavior-code` | **`same-origin`**, also on loopback: a page in the operator's browser must not drive a daemon that runs behavior code. The request's `Host` must also be an IP literal, `localhost` or the bind address, so a page on a DNS name rebound to the daemon (whose `Origin` equals its `Host`) is refused too. One line is logged at boot. A console on another origin needs `--cors-origin <its origin>`; `--cors-origin "*"` opens it again.                                                                                                                                                                        |
| Non-loopback (`0.0.0.0`, LAN) | _(none)_                              | **`same-origin`** — only requests whose `Origin` matches the request `Host` are allowed (plus non-browser callers with no `Origin` header). A warning is logged at boot.                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Any                           | `--cors-origin <url>` (×N)            | **`allowlist`** — only the listed origins are echoed back.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Any                           | `--cors-origin "*"`                   | **`any`** — explicit opt-in to open CORS.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |

For browser UIs hosted on a different origin, allowlist them:

```sh
ocpp-cp-sim --daemon --http-port 9700 \
  --cors-origin http://localhost:5173 \
  --cors-origin https://ocpp-ui.example.com
```

Or opt back into open CORS deliberately (LAN test rigs, scripted integration
tests):

```sh
ocpp-cp-sim --daemon --http-port 9700 --http-host 0.0.0.0 \
  --unsafe-remote --cors-origin "*"
```

Non-browser callers (the bundled CLI, server-to-server Socket.IO clients) do
not send an `Origin` header and are always allowed regardless of policy. The
policy only restricts cross-site browser access.

## Behind a Reverse Proxy (Traefik, nginx, Caddy, …)

This is the most common gotcha when serving the web console (`--web-console`)
behind a proxy at a public HTTPS URL. The Vite `index.html` references its
bundle with `crossorigin`, so the browser sends an `Origin` header even for the
page's own assets:

```
GET https://app.example.com/assets/index-*.js   403 (Forbidden)
GET https://app.example.com/assets/index-*.css  403 (Forbidden)
```

The daemon serves those assets fine internally (`200`), but with the
`same-origin` default it only knows its internal bind address
(`0.0.0.0:9700`), not the public URL the proxy exposes. The browser's
`Origin: https://app.example.com` does not match, so the daemon returns `403`.

Two ways to fix it:

```sh
# 1. Name the public origin explicitly (works with any proxy):
ocpp-cp-sim --daemon --http-port 9700 --web-console \
  --cors-origin https://app.example.com

# 2. Let the daemon derive the public origin from the proxy's
#    X-Forwarded-Proto / X-Forwarded-Host headers:
ocpp-cp-sim --daemon --http-port 9700 --web-console \
  --trust-forwarded-headers
```

| Bind                          | Flag                        | Effective policy                                                                                                           |
| ----------------------------- | --------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| Non-loopback (`0.0.0.0`, LAN) | `--trust-forwarded-headers` | **`same-origin` + forwarded** — also accepts `Origin` equal to `${X-Forwarded-Proto}://${X-Forwarded-Host}` (first value). |

To believe those headers only from named proxies, use `--trusted-proxy` ([Hardening](#hardening-for-shared-environments)).

> **Security:** only pass `--trust-forwarded-headers` when a **trusted** proxy
> sets those headers and the daemon is **not** reachable directly. If a client
> can hit the daemon without going through the proxy, it can spoof
> `X-Forwarded-Host` to forge an allowed origin. `--cors-origin` has no such
> caveat — prefer it when the public URL is fixed.

A worked **nginx + Authelia** example lives at
[`docs/examples/compose-reverse-proxy-sso.yml`](../examples/compose-reverse-proxy-sso.yml)
(with its [`nginx-reverse-proxy-sso.conf`](../examples/nginx-reverse-proxy-sso.conf));
it is summarized in [Reverse-proxy SSO example](../sources/reverse-proxy-sso-example.md).
A proxy that reserves the default health path is handled with `--health-path`
([Daemon → Health](../entities/daemon.md#health)).

## Hardening for shared environments

Four opt-in checks sit in front of everything else (before Basic Auth and CORS) on the API and web-console listeners. Without their flags none of them exists: requests, headers and responses are what they were (#620). The SOAP-only callback listener that serves a tunnel is not covered.

| Flag                         | What it does                                                                                                                                                                                                                                                                           | Refusal                                   |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| `--allowed-host <name>`      | Repeatable. The request's own `Host` must be one of these names (and, behind a trusted proxy, the forwarded host as well), an IP literal or `localhost`. `name:port` also matches.                                                                                                     | `403 host not allowed`                    |
| `--trusted-proxy <ip\|cidr>` | Repeatable, IPv4 or IPv6. `X-Forwarded-*` and `Forwarded` are read only when the TCP peer is in the list; from any other peer they are ignored.                                                                                                                                        | `400` on conflicting headers              |
| `--require-tls`              | A non-loopback client must have arrived over TLS, as far as a trusted proxy reports it (`proto=https`). Direct loopback callers (the bundled CLI, local probes) pass; a request from a listed `--trusted-proxy` is never direct, even from `127.0.0.1`, and must report `proto=https`. | `403 TLS required`                        |
| `--rate-limit-per-ip <n>`    | `n` requests per second per client IP (token bucket with a burst of `n`). `--rate-limit-max-ips` (default `10000`) bounds the IPs tracked. An IPv6 client is counted by its /64 (an IPv4-mapped address as its IPv4), so rotating addresses inside one /64 does not escape the limit.  | `429 rate limit exceeded` + `Retry-After` |

Rules that make the numbers trustworthy:

- **Allowed hosts** guard against DNS rebinding: a page on a name rebound to the daemon sends `Host: evil.example`, which is not listed. IP literals and `localhost` always pass because an attacker cannot rebind them. The health path is **not** exempt.
- **Trusted proxies.** Without `--trusted-proxy`, `--trust-forwarded-headers` keeps its old meaning (believe every peer); with a list it is the list that decides, and `--trusted-proxy` alone is enough to enable the forwarded-origin CORS rule for those peers. The client address behind a proxy is the right-most `X-Forwarded-For` / `for=` entry that is not itself a trusted proxy, so an entry a client invented on the left is never used. `Forwarded` (RFC 7239) and `X-Forwarded-Proto` / `-Host` / `-For` are all read; if a trusted proxy sends both forms and they disagree on protocol, host or client, the request is refused with `400` instead of picking one. From a trusted proxy the daemon believes the **right-most** element of `Forwarded` and `X-Forwarded-Proto` / `-Host` (the hop the proxy wrote), never the left-most, which a client can set. The proxy must overwrite or strip `Forwarded`, `X-Forwarded-Proto` and `X-Forwarded-Host`, and must pass the client's `Host` through (or the internal name it sends must be listed with `--allowed-host`): the allowlist checks the request's own `Host` as well as the forwarded host, so a client cannot launder a rebound name through a forged `Forwarded: host=localhost`. A request from an unlisted peer is never refused for its headers: they are ignored.
- **TLS.** The daemon speaks plain HTTP, so it can learn that a remote client used TLS only from a proxy it trusts. `--require-tls` on a non-loopback bind without `--trusted-proxy` is a startup error. Behind a reverse proxy on the same host (loopback bind), pass `--trusted-proxy 127.0.0.1`: without it the proxy's address counts as a direct local caller, so its plain-HTTP clients pass and the daemon prints a startup warning. With `--trusted-proxy 127.0.0.1` every loopback caller counts as the proxy, so the bundled CLI (`--send`, `--stop`, `--events`) gets `403 TLS required` on that daemon; stop it with a signal, or let the proxy connect from `127.0.0.1` and the CLI use `::1`. The health path is exempt (probes), like the Basic Auth gate.
- **Rate limit.** Keyed on the client address above. The tracked-IP table is bounded; when it is full the least recently seen IP is dropped, which resets that IP's bucket, so the memory is capped at the cost of a flood from more than `--rate-limit-max-ips` addresses being only approximately limited. The health path is exempt.

```sh
ocpp-cp-sim --daemon --http-host 0.0.0.0 --web-console \
  --web-console-basic-auth-user admin --web-console-basic-auth-pass secret \
  --allowed-host sim.example.com --trusted-proxy 10.0.0.0/8 \
  --require-tls --rate-limit-per-ip 20
```

## Paths in parameters are read on the daemon host

Some parameters name a file, and the daemon reads it from its own filesystem
with its own permissions: `load_scenario` / `run_scenario_file` `{file}`, the
`idTagPool.file` of `cp.create`, and the TLS `tlsCaPath` / `tlsCertPath` /
`tlsKeyPath` of `cp.create` and `cp.probe`. Any client that got through the
bind gate and Basic Auth can therefore make the daemon open any path the
daemon's user can read. What comes back is limited: a file that cannot be
read or is not of the expected kind answers a fixed `invalid_params` or
`internal` message, never the file's contents, so what can be probed is
whether a path is readable and, for a scenario or an idTag file, whether it
has that shape. This is the trust model, not a gap to
close per method: an authenticated control-plane client is treated as the
daemon's operator. Run the daemon as a user that can read only what its
charge points need, and keep the socket behind the bind gate.

## Hooks run only in the process that starts the run

A `csmsCallTrigger` may name a `hook` ([Scenario format](scenario-format.md#csmscalltrigger-hook-and-the-profile-root-schema-114), #1166): a command that makes the CSMS send the call the node waits for. A hook is a shell command, so it is never reachable from a remote caller:

- Core only defines a port (`ScenarioHooks`) and spawns nothing; it also runs in the browser and in k6.
- The runner is a per-run option of the CLI process that starts the run (the suite driver). It does not travel through RPC, the Socket.IO control plane, JSON-Lines, MCP or the scenario file, so a client of the daemon cannot start a hook, supply a runner or a profile, and a scenario loaded over `load_scenario` that carries `hook` only waits, exactly as without the field.
- The web console runs scenarios in the browser: hooks do not exist there.
- `suite run --profile` is the one place that supplies a runner (#1166): the CLI process that runs the suite hands it to its own station through `SingleCpRuntimeTarget.runTemplateWith`, which is not in the command table. JSON-Lines `run_scenario_template`, the RPC `run_scenario_template`, the daemon and MCP ignore a `hooks` or `profile` in their parameters; a test asserts that, and that no other source file creates a runner.
- The runner inherits the caller's environment and passes the run's values (charge point id, connector, EVSE, id token, transaction id) only as environment variables, never inside the command string; the simulator's own secrets are not put in it.
- The commands themselves come from the profile file the operator passes to the CLI on its own command line; the bind gate and Basic Auth are not involved.

## Authorization seam (#979)

Past the gates above, every control-plane call is authorized against a
**principal**: the identity the caller acts as. Without a role or a users file
there is one per daemon and it holds every permission:

| Authentication mode                         | Principal          | Permissions                                        |
| ------------------------------------------- | ------------------ | -------------------------------------------------- |
| No Basic Auth (loopback, `--unsafe-remote`) | `local`            | all                                                |
| `--web-console-basic-auth-*`                | `basic:<username>` | all, or the `--web-console-basic-auth-role` preset |
| `--web-console-basic-auth-users-file`       | `basic:<username>` | the preset of the user's `role`                    |

The check runs in one place per entry point, and refuses when there is no
principal or no entry (fail-closed):

- **RPC**: the Socket.IO `rpc` event and `runRpc`, which every MCP tool and
  `call_method` go through. A refused call answers `unauthorized`.
- **Method with a param rule**: `cp.snapshot.export` needs `cp:read`, and also
  `secrets:manage` when `includeSecrets` is set, because the file then carries
  the station's credentials; `cp.snapshot.import` needs `secrets:manage` for
  the same reason. A call judged without its params is refused as if the rule
  applied.
- **Event subscription**: `events.subscribe`, in both the named-event and the
  `rpc` form, checks the scope before it checks that the scope exists, so a
  refused caller learns nothing about which charge points exist. The `"*"`
  room needs its own permission (`events:all`), separate from per-charge-point
  reads (`cp:read`).
- **HTTP**: `GET /metrics` needs `metrics:read` unless `--metrics-no-auth`
  exempts it. The health path and the static console carry no control-plane
  data; the SOAP callback is OCPP-side; `/mcp` is checked per call.

The table of which permission each RPC method, subscription scope and HTTP
route needs is `packages/contracts/src/controlPlaneAccess.ts`. It is typed over
every method in the contracts and a test fails when a method or scope has no
entry. The role presets there (viewer, operator, editor, admin) are
provisional. A principal is narrowed by the `role` of its user in the users
file, or by `--web-console-basic-auth-role <viewer|operator|editor|admin>` (default
`admin`): the shared Basic Auth credential then acts as that preset over
Socket.IO, MCP and `/metrics` alike, for example to hand out a read-only
console. That flag is one role for everyone who knows the credential of the
flags; use the users file for several.

| Preset     | Permissions                                                                                                                 |
| ---------- | --------------------------------------------------------------------------------------------------------------------------- |
| `viewer`   | `cp:read`, `scenario:read`, `logs:read`, `config:read`                                                                      |
| `operator` | viewer + `cp:operate`, `scenario:execute`                                                                                   |
| `editor`   | operator + `cp:write`, `scenario:write`, `config:write`                                                                     |
| `admin`    | every permission, including `secrets:manage`, `behavior:code`, `server:manage`, `events:all`, `metrics:read`, `logs:manage` |

A narrowed console still works for reading: it subscribes to `registry`,
`config`, `scenario-definitions` and per-charge-point rooms, not to `"*"`.
The CLI's `--events` without `--cp-id` subscribes to `"*"` and needs `admin`.

The JSON-Lines CLI (`--json`) is not covered: it drives a charge point in its
own process over stdin, with the rights of whoever started it.

## Roadmap

Bearer-token auth or mTLS can be added at the HTTP/socket boundary without
changing CP command method names ([Control plane → Limits & roadmap](control-plane.md#limits--roadmap)).
