---
title: Daemon (server mode)
type: entity
summary: The long-lived Node or Bun process that hosts many charge points and exposes one Socket.IO control plane, health, optional web-console assets, SOAP callbacks, and the MCP endpoint over a single HTTP port.
sources:
  - apps/cli/src/server/
  - apps/cli/src/main.ts
  - apps/cli/src/cli/
  - scripts/bench/README.md
related:
  - ../concepts/error-reporting.md
  - cli.md
  - web-console.md
  - docker-image.md
  - mcp-endpoint.md
  - ../concepts/control-plane.md
  - ../concepts/access-control.md
  - ../concepts/state-persistence.md
  - ../concepts/log-format.md
  - ../concepts/file-hot-reload.md
  - ../analyses/fleet-load-and-observability-roadmap.md
  - ../sources/bench-readme.md
  - open-ev-directory.md
  - ../concepts/vehicle-profiles.md
  - ../concepts/charger-engine.md
updated: 2026-12-28
---

# Daemon (server mode)

The simulator can run as a long-lived process on Node >= 22.13 or on Bun (#916; [CLI → Runtimes](cli.md#runtimes)). A single daemon can host
**many charge points** concurrently and exposes one Socket.IO control plane for
the browser UI, the bundled CLI client, and external agents. The wire contract
of that control plane is documented in [Control plane](../concepts/control-plane.md);
this page is about the process itself.

HTTP is only the carrier:

- `GET /v1/healthz` returns `{ "ok": true, "version": "…" }` and is unauthenticated.
- `GET/POST /socket.io/` are the Socket.IO / Engine.IO transport paths.
- Static assets are served only when `--web-console` is enabled.
- All former REST control endpoints and the Unix-domain socket listener are
  removed (see [REST → Socket.IO migration](../analyses/rest-to-socketio-migration.md)).

> All examples below use the installed `ocpp-cp-sim` command. From a source
> checkout (no install), `bun apps/cli/src/main.ts …` is interchangeable everywhere.

## Starting the Server

```bash
# Background daemon on TCP loopback (default http://127.0.0.1:9700)
ocpp-cp-sim --daemon &

# Background daemon on a custom TCP port
ocpp-cp-sim --daemon --http-port 9701 &

# Foreground Socket.IO server
ocpp-cp-sim --http-port 9700

# Daemon + bundled browser UI on the same origin
ocpp-cp-sim --daemon --web-console

# Bootstrap a CP at startup
ocpp-cp-sim --daemon \
  --cp-id CP001 --ws-url ws://localhost:9000/ocpp &

# Bind beyond loopback only with Basic Auth or an explicit unsafe override
ocpp-cp-sim --daemon --http-host 0.0.0.0 \
  --web-console-basic-auth-user admin \
  --web-console-basic-auth-pass secret
```

| Flag                                        | Default                      | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ------------------------------------------- | ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--daemon`                                  | -                            | Background server. When no `--http-port` is supplied, listens on `127.0.0.1:9700`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `--http-port <port>`                        | `9700` with bare `--daemon`  | TCP port for health, Socket.IO, and optional web console assets.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `--http-host <addr>`                        | `127.0.0.1`                  | TCP bind address. Non-loopback binds require either `--web-console-basic-auth-user/pass` or `--unsafe-remote`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `--cp-count <n>`                            | `1`                          | Bootstrap N charge points instead of one, sharing every option but the id. Requires `--cp-id` as the id stem, and a server mode (#295).                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `--cp-id-pattern <tpl>`                     | `<cp-id>{n:03}`              | Id template used with `--cp-count`. `{n}` is the index, `{n:03}` zero-pads it. The fleet registers before it dials, then connects 8 at a time.                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `--blueprint <file>`                        | none                         | Repeatable: load [blueprint](../concepts/control-plane.md#blueprints) JSON (one blueprint or an array) at startup, e.g. a [documented charger preset](../concepts/charger-presets.md) from `docs/examples/blueprints/`. Read-only; they join `blueprint.list` and `cp.create_many` and win over a stored blueprint with the same id. A file that cannot be read, does not match the schema (including an unknown `schemaVersion`) or reuses a built-in or already-loaded id exits 1; refused outside a server mode (#331).                                                                      |
| `--fleet-template <file>`                   | none                         | Repeatable: load [fleet template](../concepts/fleet-templates.md) JSON (one template or an array) at startup. Read-only; they join `fleet.template.list` and `fleet.create` and win over a stored template with the same id. A file that cannot be read or does not match the schema exits 1; refused outside a server mode (#445).                                                                                                                                                                                                                                                             |
| `--bootstrap-concurrency <n>`               | `8`                          | How many bootstrapped charge points connect and start their startup scenario at once. A positive integer; anything else exits 1 (#610).                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `--start-delay <ms>`                        | `0`                          | Stagger the fleet: the charge point at index `i` (0-based, id order) does not begin to start before `i × ms` after the bootstrap began. Concurrency still applies on top. A non-negative integer (#610).                                                                                                                                                                                                                                                                                                                                                                                        |
| `--start-jitter <ms>`                       | `0`                          | Push each scheduled start back by a seeded uniform draw in `[0, ms)`. A non-negative integer (#610).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `--start-seed <n>`                          | `0`                          | Seed of the jitter. The draw for an index depends only on the seed and the index, so the same flags give the same schedule on every run, and growing `--cp-count` does not move earlier charge points. Refused without `--start-jitter` (#610).                                                                                                                                                                                                                                                                                                                                                 |
| `--label <key=value>`                       | none                         | Repeatable: [label](../concepts/control-plane.md#charge-point-labels) every bootstrapped charge point, so a fleet comes up grouped for `cp.list { labels }`. Split on the first `=`; a bad key or value, a key given twice or more than 32 labels is refused at startup, and so is the flag without `--cp-id`, outside a server mode or beside `--send` / `--stop` / `--events`. A charge point restored from `--state-db` keeps its stored labels, and the startup log says so (#472).                                                                                                         |
| `--metrics`                                 | off                          | Serve `GET /metrics` (Prometheus text exposition). Off by default; the path 404s without it. See [Metrics](#metrics).                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `--metrics-no-auth`                         | off                          | Implies `--metrics` and serves it outside the Basic Auth gate. Trusted networks only; exempts nothing else.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `--watch`                                   | off                          | Re-read the idTag and scenario files this daemon loaded when they change on disk, debounced. Off by default; **refused outside a server mode** (`--daemon`, `--http-port`, `--web-console`) rather than accepted and ignored. See [File hot-reload](#file-hot-reload) (#314).                                                                                                                                                                                                                                                                                                                   |
| `--behavior <file>`                         | -                            | Load [behavior code](cli.md#behavior-code---behavior-and-behavior-build) into the library; a charge point runs all of it unless its `behaviors` list picks ids (restored and RPC-created ones included; repeatable. Needs `--allow-behavior-code`.                                                                                                                                                                                                                                                                                                                                              |
| `--allow-behavior-code`                     | -                            | Explicit opt-in to run code from disk. Refused together with `--unsafe-remote`, with exit code 1. Switches CORS to same-origin and refuses a `Host` that is not an IP literal, `localhost` or the bind address.                                                                                                                                                                                                                                                                                                                                                                                 |
| `--event-seq`                               | off                          | Stamp every charge point event with `seq`, a per-charge-point counter (1, 2, ...), on Socket.IO and so in `--events` output. A client can order events and see a gap; the counter restarts when the daemon does. Off: no `seq` key anywhere and `server.info` has no `eventSeq` key; on: `server.info.eventSeq` is `true` ([Control plane](../concepts/control-plane.md)).                                                                                                                                                                                                                      |
| `--allow-behavior-reload`                   | off                          | Answer the `behavior.reload` method without watching the files (it re-reads the `--behavior` files and runs their code). Without this flag or `--watch-behaviors` the method is refused (`unavailable`), so new code enters a running daemon only when the operator asked for it. Needs `--behavior`.                                                                                                                                                                                                                                                                                           |
| `--watch-behaviors`                         | off                          | **Implies permission to reload** (like `--allow-behavior-reload`). Reload a `--behavior` file when it (or a file in its directory) changes, debounced; the new version reaches every charge point running it with no restart. A file that does not build keeps the old version. `behavior.reload` does the same on demand ([Control plane → Behaviors](../concepts/control-plane.md#behaviors)).                                                                                                                                                                                                |
| `--use-behavior <id>`                       | all loaded                   | Choose which loaded behaviors the charge points the command line itself starts (`--cp-id`, `--cp-count`) run; repeatable; replaces the selection the state database stored for a restored id (logged). An unknown id exits 1 naming the loaded ids. Needs `--behavior`. [CLI → choosing behaviors](cli.md#choosing-behaviors-per-charge-point-and-reloading-them).                                                                                                                                                                                                                              |
| `--inbound-validation <off\|warn\|enforce>` | `warn`                       | OCPP 1.6J inbound CALL payload validation for the charge points the command line itself starts (#593); the same flag as in [CLI](cli.md). Charge points created over the control plane set `inboundValidation` in `cp.create`. Persisted with `--state-db`.                                                                                                                                                                                                                                                                                                                                     |
| `--unsafe-remote`                           | -                            | Allows a non-loopback daemon bind without web-console Basic Auth. Use only on trusted networks or when another boundary handles access.                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `--web-console [<port>]`                    | -                            | Serve the bundled browser UI alongside health and Socket.IO. Without a port, shares `--http-port`; with a port, serves the UI on that listener.                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `--web-console-dist <dir>`                  | -                            | Serve the console from this directory instead of searching for a bundled `dist/`. Must contain `index.html`; a path that does not is a startup error, not a fallback. The [desktop app](desktop-app.md#how-the-sidecar-finds-the-web-console) passes its Tauri resource dir here (#319).                                                                                                                                                                                                                                                                                                        |
| `--web-console-basic-auth-user <u>`         | -                            | Enables inbound Basic Auth for static assets and the Socket.IO handshake. Must be paired with `--web-console-basic-auth-pass`. The configured health path is exempt.                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `--web-console-basic-auth-pass <p>`         | -                            | Password for the inbound web-console / Socket.IO auth gate.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `--cors-origin <origin>`                    | loopback: local; other: same | Restrict browser Origins. Repeat for an allowlist, or pass literal `"*"` to opt into open CORS. See [Access control → CORS](../concepts/access-control.md#cors).                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `--trust-forwarded-headers`                 | -                            | With same-origin CORS, also accept the public origin reported by `X-Forwarded-Proto` and `X-Forwarded-Host`. Use only behind a trusted reverse proxy.                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `--trusted-proxy <ip\|cidr>`                | none                         | Repeatable. Believe `X-Forwarded-*` / `Forwarded` only from peers in these IPs / CIDRs, and treat the `X-Forwarded-For` chain behind them as the client address; a request whose `Forwarded` and `X-Forwarded-*` disagree gets `400`. Implies the header trust of `--trust-forwarded-headers` for those peers. See [Access control → Hardening](../concepts/access-control.md#hardening-for-shared-environments).                                                                                                                                                                               |
| `--allowed-host <name>`                     | none                         | Repeatable. Answer only to these `Host` names (plus IP literals and `localhost`); other names get `403`. Against DNS rebinding. See [Access control → Hardening](../concepts/access-control.md#hardening-for-shared-environments).                                                                                                                                                                                                                                                                                                                                                              |
| `--require-tls`                             | off                          | Refuse (`403`) a non-loopback client that did not arrive over TLS, as a `--trusted-proxy` reports it. Needs `--trusted-proxy` on a non-loopback bind; behind a same-host proxy on a loopback bind pass `--trusted-proxy 127.0.0.1` too (a startup warning says so). A request from a trusted proxy must report `https`, even from loopback; the health path is exempt.                                                                                                                                                                                                                          |
| `--rate-limit-per-ip <n>`                   | `0` (off)                    | Requests per second one client IP may make (token bucket, burst `n`); excess gets `429` with `Retry-After`. The health path is exempt.                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `--rate-limit-max-ips <n>`                  | `10000`                      | Client IPs the rate limiter tracks at once; the least recently seen is dropped past it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `--unix-socket <path\|none>`                | deprecated accepted no-op    | Accepted for launcher compatibility, prints a warning, and is ignored. The control plane is TCP Socket.IO only.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `--state-db <path>`                         | _(in-memory)_                | Persist scenarios, ChangeConfiguration overrides, charging profile state, availability flags, pending transaction messages, registered CPs and logs to a SQLite file (see [State persistence](../concepts/state-persistence.md)).                                                                                                                                                                                                                                                                                                                                                               |
| `--log-format <fmt>`                        | `plain`                      | `plain` writes the legacy `[ts] [LEVEL] [TYPE] message` lines; `json` writes one JSON Lines object per line for structured-log collectors (see [Log format](../concepts/log-format.md)).                                                                                                                                                                                                                                                                                                                                                                                                        |
| `--log-level <level>`                       | `debug`                      | `debug`, `info`, `warn` or `error`: lines below it are dropped from the console and `--log-file`. The `logs` table and `logs.get` keep every entry. See [Log format → Level and file output](../concepts/log-format.md#level-and-file-output).                                                                                                                                                                                                                                                                                                                                                  |
| `--log-file <path>`                         | none                         | Also append the console log lines (the Logger output, including the wire lines) to this file.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `--log-max-size <size>`                     | none                         | Rotate `--log-file` before it passes this size (`10m`, `512k`, bytes).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `--log-rotate-daily`                        | off                          | Rotate `--log-file` when the local date changes.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `--log-keep <n>`                            | `5`                          | Rotated files kept (`file.1` … `file.n`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `--health-path <path>`                      | `/v1/healthz`                | Absolute path for the health-check JSON. The default is the only built-in health endpoint; set a custom path only when a proxy reserves the default.                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `--shutdown-stop-transactions`              | off                          | On any shutdown (SIGINT / SIGTERM, `server.shutdown`) stop every running transaction and wait for the CSMS to answer before exiting. See [Daemon → Shutdown and restore](daemon.md#shutdown-and-restore).                                                                                                                                                                                                                                                                                                                                                                                       |
| `--shutdown-wait-ms <ms>`                   | `5000`                       | Longest wait for those answers. A second signal ends the wait. Also the wait of `cp.delete` / `disconnect` with `stopTransactions: true` ([Control plane](../concepts/control-plane.md#stopping-transactions-on-close)), which needs no `--shutdown-stop-transactions`.                                                                                                                                                                                                                                                                                                                         |
| `--log-max-lines-per-cp <n>`                | `10000`                      | Newest log lines of a charge point kept in memory; 0 = no limit ([Retention](../concepts/log-format.md#retention)).                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `--log-max-lines <n>`                       | `1000000`                    | The same for all charge points together: over it, the one with the most lines loses its oldest.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `--log-db-max-rows-per-cp <n>`              | `10000`                      | Per-charge-point cap of persisted log rows in `--state-db` (the latest rows are kept; the trim runs about every 500 inserted rows, so a station can briefly hold 10% more). A whole number; 0 or anything below 100 is raised to 100, since persistence is never switched off. Also `OCPP_CP_LOG_DB_MAX_ROWS_PER_CP`; the flag wins. Rejected: negative or fractional values. About 200 bytes a row ([Log format](../concepts/log-format.md#retention)).                                                                                                                                        |
| `--rpc-rate-limit <n>`                      | `100`                        | Control-plane calls per second one Socket.IO connection may make (token bucket, burst `n`); see [Control plane](../concepts/control-plane.md). A whole number, 1 or more.                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `--no-connect-restored`                     | off                          | Restore the charge points of `--state-db` without dialling them; connect with `connect` / `cp.bulk`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `--cp-bulk-wait-ms <ms>`                    | `10000`                      | Per-charge-point wait of `cp.bulk`, `cp.scenario.run` and `cp.network_sim.save` ([Control plane](../concepts/control-plane.md#charge-point-labels)).                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `--soap-path <path>`                        | `/ocpp/soap`                 | Path prefix of the hosted OCPP-S `ChargePointService` callback endpoint (see [OCPP versions & transports](../concepts/ocpp-versions-and-transports.md)).                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `--soap-tunnel <none\|ngrok>`               | `none`                       | Expose the OCPP-S callback endpoint through an ngrok tunnel and derive the callback URL from its public origin; the tunnel forwards to a dedicated listener that serves the callback route only (`--soap-tunnel-port`), bound before the tunnel opens; socket.io, console and MCP are not published. The public URL and an exposure warning are logged at startup; a spawned agent is killed on shutdown and its unexpected exit stops the daemon with code 1 (see [OCPP versions & transports → Tunnels](../concepts/ocpp-versions-and-transports.md#exposing-the-callback-through-a-tunnel)). |
| `--ngrok-auth-token <token>`                | -                            | ngrok authtoken for the spawned agent, passed through its environment and never logged.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `--ngrok-domain <domain>`                   | -                            | Reserved ngrok domain for the spawned agent.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `--ngrok-api-url <url>`                     | -                            | Attach to a running agent's local API (Docker sidecar) instead of spawning one.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `--soap-tunnel-port <port>`                 | `0`                          | Local port of the SOAP-only listener the tunnel forwards to (`0`: a free port). Required with `--ngrok-api-url`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `--oed-base-url <url\|none>`                | `OED_BASE_URL`, else public  | [Open EV Directory](open-ev-directory.md) API the console imports [vehicle profiles](../concepts/vehicle-profiles.md) through, with the daemon's key if any (#458). Default `https://evdb.juherr.dev`; `none` turns import off (`vehicle_catalog.*` answers `unavailable`).                                                                                                                                                                                                                                                                                                                     |
| `--oed-api-key-file <path>`                 | `OED_API_KEY_FILE`           | File holding the Open EV Directory API key (a Docker secret, say); else `OED_API_KEY_FILE`, else the key in `OED_API_KEY`. Unreadable or empty: exit 1. No flag takes the key itself (`ps` shows a command line).                                                                                                                                                                                                                                                                                                                                                                               |
| `--reservation-authorize-id-tag`            | off                          | OCPP 1.6 ReserveNow authorizes the reservation's `idTag` first, for the charge points the command line itself starts (#595); the same flag as in [CLI](cli.md). Charge points created over the control plane set `reservationAuthorizeIdTag` in `cp.create`. Persisted with `--state-db`.                                                                                                                                                                                                                                                                                                       |
| `--meter-value-decimal-separator <.\|,>`    | `.`                          | OCPP 1.6 meter values with a decimal comma (#1133), for the charge points the command line itself starts; the same flag as in [CLI](cli.md). Charge points created over the control plane set `meterValueDecimalSeparator` in `cp.create`. Persisted with `--state-db`.                                                                                                                                                                                                                                                                                                                         |
| `--empty-meter-values`                      | off                          | Periodic and clock-aligned samples of a running transaction with no sampled values (#1134), for the charge points the command line itself starts; the same flag as in [CLI](cli.md). Over the control plane: `emptyMeterValues` in `cp.create`. Persisted with `--state-db`.                                                                                                                                                                                                                                                                                                                    |

The four startup pacing flags (`--bootstrap-concurrency`, `--start-delay`,
`--start-jitter`, `--start-seed`, #610) need `--cp-id` and a server mode, and
are refused with exit code 1 next to a client mode (`--send`, `--stop`,
`--events`), outside a server mode, or when `(--cp-count - 1) × --start-delay +
--start-jitter` exceeds 2147483647 ms (the longest timer; a longer schedule
would collapse silently). They pace only the charge points this command line
bootstraps: charge points restored from `--state-db` are not paced. A charge
point deleted (`cp.delete`) or replaced (`cp.update`) while it waits for its
slot or offset is skipped, with a log line, rather than dialled.

The full flag list, including the CP-bootstrap and startup-scenario flags, is
in [CLI → CLI Options](cli.md#cli-options).

## HTTP Surfaces

| Method | Path                                  | Auth                                          | Returns / purpose                                                                                                        |
| ------ | ------------------------------------- | --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| GET    | `/v1/healthz`                         | Exempt                                        | `{ "ok": true, "version": "…" }`; used for browser Local/Remote detection, readiness checks, and Docker healthchecks.    |
| GET    | `/socket.io/`                         | Socket.IO handshake auth if enabled           | Engine.IO polling / upgrade transport. Not a REST control endpoint.                                                      |
| POST   | `/socket.io/`                         | Socket.IO handshake auth if enabled           | Engine.IO polling transport. Not a REST control endpoint.                                                                |
| POST   | `<soapPath>/:cpId/ChargePointService` | HTTP Basic Auth if enabled or trusted network | OCPP SOAP (1.2 / 1.5 / 1.6S) CSMS-to-CP callback endpoint. Default `soapPath` is `/ocpp/soap`.                           |
| POST   | `/mcp`                                | HTTP Basic Auth if enabled                    | MCP Streamable HTTP endpoint (tools and OCPP schema resources, stateless JSON-RPC). See [MCP endpoint](mcp-endpoint.md). |
| GET    | `/metrics`                            | HTTP Basic Auth if enabled (see below)        | Prometheus text exposition, when `--metrics` is passed. 404 otherwise. See [Metrics](#metrics).                          |
| GET    | static asset URL                      | HTTP Basic Auth if enabled                    | Web console assets when `--web-console` is enabled. Unknown page paths fall back to `index.html`.                        |

Every other `/v1/*` path returns `404`.

The OCPP SOAP callback endpoint (1.2 / 1.5 / 1.6S) relies on the same HTTP
Basic-auth gate as the web console, or on a trusted network boundary when that
gate is disabled. OCPP-S has no per-message authentication field, so the
simulator does not add a non-standard shared secret to SOAP payloads. With
`--soap-tunnel` the same route is also served by a dedicated listener
(`--soap-tunnel-port`) that the tunnel forwards to: that listener answers `404`
to every other path and has no Basic-auth gate — the CSMS is its only client —
see [OCPP versions & transports → Tunnels](../concepts/ocpp-versions-and-transports.md#exposing-the-callback-through-a-tunnel).

## Health

```
GET /v1/healthz
→ { "ok": true, "version": "0.7.6" }
```

`ok` is what readiness probes assert on. `version` is the running build, so you
can confirm which image a deployment is actually serving without an
authenticated round-trip. It reads `APP_VERSION` if set, otherwise the release's
stamped `package.json`; an unstamped build reports `<sha7>-dev` when the commit
is stamped through `APP_COMMIT` (the GHCR branch images, see
[Docker image](docker-image.md#version-reported-by-a-build)) and `local-dev`
when nothing is — never a bare `0.0.0` that could be mistaken for a release.
The same value appears as `scenario_report.simulatorVersion` and MCP
`serverInfo.version`; the rule lives in `packages/contracts/src/buildVersion.ts`, shared
with the web console's label.

The path is configurable via `--health-path <path>` (default `/v1/healthz`).
Change it when a reverse proxy in front of the daemon reserves the default path
— for example Google Front End in front of Cloud Run returning 404 directly on
certain reserved paths before the request hits the container.

The browser UI's Remote-mode auto-detect probe targets the path inlined at UI
build time via `VITE_HEALTH_PATH` (same default). The UI build value and daemon
`--health-path` must match (see [Local vs Remote mode](../concepts/local-vs-remote-mode.md)
and [Docker image → Custom health-check path](docker-image.md#custom-health-check-path)).

## Metrics

`--metrics` serves `GET /metrics` as Prometheus text exposition (`text/plain;
version=0.0.4`). It is **opt-in**: without the flag the path answers `404`
explicitly — reserved rather than left to fall through to the web console's
SPA fallback, which would otherwise answer `200` with `index.html` and let a
scraper read HTML as a successful scrape. Setting `--health-path /metrics`
alongside `--metrics` is refused at startup, since the health route matches
first and would leave the metrics endpoint unreachable.

| Metric                                            | Type      | Labels                | Meaning                                               |
| ------------------------------------------------- | --------- | --------------------- | ----------------------------------------------------- |
| `ocppcp_charge_points`                            | gauge     | `state`               | Registered charge points by current status.           |
| `ocppcp_connectors`                               | gauge     | `status`              | Connectors across all charge points.                  |
| `ocppcp_transactions_active`                      | gauge     | —                     | Connectors currently in a transaction.                |
| `ocppcp_ocpp_messages_total`                      | counter   | `action`, `direction` | OCPP messages observed.                               |
| `ocppcp_ocpp_call_errors_total`                   | counter   | `action`              | CALLERROR frames.                                     |
| `ocppcp_ocpp_call_duration_seconds`               | histogram | `action`              | CALL to CALLRESULT/CALLERROR round trip.              |
| `ocppcp_ocpp_call_timeouts_total`                 | counter   | `action`              | CALLs the transport gave up on.                       |
| `ocppcp_ocpp_pending_calls_evicted_total`         | counter   | —                     | Latency-correlation cache overflows.                  |
| `ocppcp_rpc_requests_total`                       | counter   | `method`, `outcome`   | Control-plane rpc calls.                              |
| `ocppcp_ws_reconnects_total`                      | counter   | —                     | WebSocket reconnect attempts.                         |
| `ocppcp_auto_traffic_cycles_total`                | counter   | `result`              | AutoTraffic cycles: `attempted`, `skipped`.           |
| `ocppcp_auto_traffic_steps_total`                 | counter   | `step`, `outcome`     | AutoTraffic authorize/start/stop outcomes.            |
| `ocppcp_auto_traffic_consecutive_skips`           | gauge     | —                     | Current run of skipped cycles (max over connectors).  |
| `ocppcp_auto_traffic_first_run_timestamp_seconds` | gauge     | —                     | First AutoTraffic cycle (Unix s; absent before any).  |
| `ocppcp_auto_traffic_last_run_timestamp_seconds`  | gauge     | —                     | Latest AutoTraffic cycle (Unix s; absent before any). |

The AutoTraffic series (#603) sum the [background traffic](../concepts/control-plane.md#background-traffic)
counters of the connectors that run it; a connector whose traffic is turned off
drops out (a reconfigure keeps its counters), so a counter can fall, which Prometheus reads as a reset.

**No `cpId` label, deliberately.** It is unbounded by construction once a
daemon holds a fleet, and a Prometheus server pays for every series it has ever
seen. Per-charge-point detail stays in `cp.list` and the event stream.

**No charge-point labels either, never.** [Labels](../concepts/control-plane.md#charge-point-labels)
(#446) are operator-chosen keys and values, so they are exactly as unbounded
as `cpId`: no metric uses a label key or value as a Prometheus label, and none
will. To look at a group, select it with `cp.list { labels }` and aggregate on
the client side; to act on one, `cp.bulk { labels, action }` (#470) carries no
label into a metric either: it counts as one `cp.bulk` call in
`ocppcp_rpc_requests_total`.

**`/metrics` is behind the Basic Auth gate by default**, unlike
[`/v1/healthz`](#health). The health probe is exempt because container probes
need it unprompted and it says almost nothing; `/metrics` exposes fleet size
and traffic shape. `--metrics-no-auth` (which implies `--metrics`) serves it
outside the gate for a trusted network — and exempts nothing else.

Gauges are read from the live registry at scrape time rather than tracked
incrementally: a charge point's state changes through many paths (RPC,
scenario, CSMS command, reconnect), and a counter that had to be decremented on
every one of them would drift. `ocppcp_transactions_active` counts connectors
with a transaction start time rather than a transaction id — the numeric id is
`0` until the CSMS answers `StartTransaction` on 1.6 and is never set at all on
2.x.

Message counters come from the same log-stream seam `--trace-output` uses, so
they cover OCPP-J and SOAP alike. `ocppcp_ocpp_call_duration_seconds` is
**OCPP-J only**: a SOAP log line carries no message id, so there is nothing to
correlate a response back to its request with.

`ocppcp_ocpp_call_timeouts_total` exists because the duration histogram cannot
see an unanswered CALL: a duration is only observed when the CALLRESULT or
CALLERROR arrives, so a CSMS that never answers contributes **no observation at
all** — a saturated CSMS would otherwise report zero slow calls and zero
errors, the opposite of the truth. It is incremented by a per-CALL timer
firing, matched off the log line it writes: the **OCPP-1.6J per-CALL watchdog**
(`SERIAL_CALL_TIMEOUT_MS`, 30s, in
`packages/core/src/cp/infrastructure/transport/v16/serialCallQueueV16.ts`), and
on 2.0.1 / 2.1 the **`MessageTimeout`** timer of the one-CALL-in-flight
pipeline (Part 4 §4.1.1; `OCPPCommCtrlr.MessageTimeout`, 30s by default, in
`packages/core/src/cp/infrastructure/transport/v201/`), including a
TransactionEvent's own timer. It is therefore a protocol fact — the transport
abandoned this CALL — and **never** a fact about the daemon's own bookkeeping.

Coverage is the same on every OCPP-J version (SOAP has no per-CALL timer, so
it is not counted). A 2.x CALL is counted when its `MessageTimeout` expires,
which is configurable per station, so the timeout length differs from 1.6J's
fixed 30s. A CALL the CSMS
answers _after_ the watchdog fired is counted here **and** lands in the
histogram's `+Inf` bucket — those are different facts (given up on / answered
late), and neither is double-counted as the other.

`ocppcp_ocpp_pending_calls_evicted_total` is the separate, unlabelled counter
for the other thing that can happen to an in-flight CALL: the recorder
remembers at most `MAX_PENDING_CALLS` (4096) of them for latency correlation
and drops the oldest past that. That is a **capacity event in the recorder, not
a timeout** — the transport still holds the CALL and the CSMS may answer it a
millisecond later. Until #302 it incremented the timeout counter, which made
that counter report load rather than failure, and did so worst at exactly the
fleet sizes a scale run is trying to characterise, since 4096 concurrent
pending CALLs is a big-fleet condition; it also double-counted any CALL whose
watchdog fired after its eviction. What an eviction actually costs is one
duration sample, so a non-zero value here means the histogram beside it is
incomplete by that many observations — which is the reason to expose it rather
than drop it silently.

`--metrics` must be passed at startup. Charge points restored from
`--state-db` subscribe as they are constructed, so a recorder created later
would leave every persisted charge point visible in the gauges and silent in
every counter.

## Controlling a Running Daemon

Three clients speak the control plane:

- the [web console](web-console.md) in Remote mode,
- the bundled [CLI client modes](cli.md#4-client-modes---send----events----stop)
  (`--send`, `--events`, `--stop`, `analyze --from-daemon`),
- any external Socket.IO client, MCP client ([MCP endpoint](mcp-endpoint.md))
  or the [Java/Testcontainers harness](../sources/testcontainers-java-readme.md).

Authenticating those clients to a daemon started with
`--web-console-basic-auth-*` is described in
[Access control → Authenticating to a protected daemon](../concepts/access-control.md#authenticating-to-a-protected-daemon).

The reconnect flags (`--reconnect-*`, `--boot-retry-limit`, [CLI](cli.md)) set the
policy of the charge point started with the daemon. A charge point created over the
control plane takes `transport.reconnect` on `cp.create` / `cp.update` (an update that
omits `transport` keeps the current one); it is stored in `charge_points.transport_options`
and restored with the charge point. The WebSocket client options (`--ws-*`, `transport.ws`: handshake timeout, compression, max
payload, proxy, local address) travel the same way; an option the daemon's runtime cannot honour
refuses the charge point (Bun: `maxPayloadBytes`, `localAddress`). Details and defaults:
[Reconnect policy](../concepts/ocpp-versions-and-transports.md#reconnect-policy-and-retrybackoff-609).

## Security posture

The default bind address is `127.0.0.1`. Exposing the daemon beyond loopback
requires either `--web-console-basic-auth-user/pass` or `--unsafe-remote`, and
should be paired with a tight `--cors-origin` allowlist when browsers can reach
the daemon. The full rules — bind gate, Basic Auth, CORS modes, reverse
proxies, and the opt-in Host allowlist, trusted proxies, TLS requirement and per-IP rate limit — are in [Access control](../concepts/access-control.md).

Behavior code is the one thing that gives a file the process's full authority, so
the daemon takes it from its command line only: `--behavior <file>` needs
`--allow-behavior-code`, and `--allow-behavior-code` is refused together with
`--unsafe-remote`. With `--allow-behavior-code` the default CORS policy is
same-origin on every bind (see [Access control](../concepts/access-control.md#cors)).
No Socket.IO method, MCP tool or OCPP message loads code; a
scenario sent over `load_scenario` is data even if it contains code-like fields
([CLI → Behavior code](cli.md#behavior-code---behavior-and-behavior-build)).
What the control plane can do with behaviors is **select by id** (`behaviors` on
`cp.create` / `cp.create_many` / `cp.update` / blueprints, `cp.behaviors.set`), list them
(`behavior.list`) and, when the daemon was started with `--watch-behaviors` or
`--allow-behavior-reload`, re-read the files given at start (`behavior.reload`, no parameters:
no path and no code from the caller) — see
[Control plane → Behaviors](../concepts/control-plane.md#behaviors). A daemon started
with `--cp-id` can pick the bootstrap charge points' behaviors with `--use-behavior <id>`.

**What the code trust covers** (the full statement is in [Charger engine → Loading code and the trust
line](../concepts/charger-engine.md#loading-code-and-the-trust-line)): the files named on the command line **and
every file they import**, and with `--watch-behaviors` **every file in their directories** — anyone who can write
there runs code in the daemon on the next debounce. Basic Auth beyond loopback does not forbid code:
`--allow-behavior-code` is refused only together with `--unsafe-remote`, so an authenticated caller may
`cp.behaviors.set` and, with `--allow-behavior-reload`, `behavior.reload`; they cannot supply code, but they can make
the daemon re-read files someone else changed. The MCP tools `cp_behaviors_set` and `behavior_reload` give an agent
the same two levers ([MCP endpoint](mcp-endpoint.md)). A daemon that runs code also refuses a `Host` that is not an
IP literal, `localhost` or the bind address (DNS rebinding).
The [Open EV Directory](open-ev-directory.md#keys-and-redaction) API key
(#458) is read from a file or the environment, never from a flag; it is sent
only to the catalog, never to a browser, an event or a log, and `server.info`
says only whether one is set.

## Shutdown and restore

**Shutdown today (#622).** SIGINT, SIGTERM or the `server.shutdown` RPC stops the HTTP listeners and the file watchers, closes every charge point's WebSocket and exits `0`. It sends **no** `StopTransaction` / `TransactionEvent(Ended)`: a transaction running at that moment stays open on the CSMS, and with `--state-db` the next start restores it and reconciles the [charging session](../concepts/charging-sessions.md). This stays the default.

`--shutdown-stop-transactions` changes the order. Before anything is torn down the daemon stops every running transaction (reason `Other`; 2.x `stoppedReason` `Other` and `triggerReason` `AbnormalCondition`, since the default `StopAuthorized` would say an EV driver authorized the stop), then waits for the CSMS to answer each stop (`CALLRESULT` or `CALLERROR` for the `StopTransaction` / `TransactionEvent(Ended)` frame), up to `--shutdown-wait-ms` (default `5000`) for the whole daemon. A transaction opened while the daemon waits (a `start_transaction` command, a scenario, background traffic) is stopped too. Charge points that are offline are not waited for, and neither are OCPP-S (SOAP) charge points, whose answers are not observed: an offline stop stays in the pending-message queue. A stop written but still unanswered when the wait ends (the limit, or a second signal) is queued for the next start, like a stop that was never sent (OCPP 1.6 §3.7, errata 3.36; 2.x E04 / E12). The queue is replayed on the next start only with `--state-db`; without it the queue is in memory and gone at exit. A second SIGINT / SIGTERM skips what is left of the wait. The e2e `e2e/daemonShutdown.gocpp.e2e.ts` confirms the `StopTransaction` on SIGTERM against the gocpp CSMS, and that without the flag none is sent.

**One charge point.** `cp.delete` and `disconnect` with `stopTransactions: true` do the same for one charge point before closing it (optional `reason`, default `Other`; same trigger, same `--shutdown-wait-ms` bound), whether or not the daemon runs with `--shutdown-stop-transactions`; without the param they send nothing ([Control plane → Stopping transactions on close](../concepts/control-plane.md#stopping-transactions-on-close)).

**Restore.** With `--state-db` every stored charge point is rebuilt at start and dialled (after the watches are back, see [File hot-reload](#file-hot-reload)). `--no-connect-restored` rebuilds them and leaves them disconnected until `connect` or `cp.bulk { action: "connect" }`; a charge point named by `--cp-id` is still connected by the bootstrap.

**Waits.** `cp.bulk` (including `reset`), `cp.scenario.run` and `cp.network_sim.save` wait for each charge point at most 10 s; `--cp-bulk-wait-ms` changes that ([Control plane](../concepts/control-plane.md#charge-point-labels)). A Reset itself needs no wait of the daemon's own: the station answers, stops its transactions and reconnects.

## Error reporting

`OCPP_SIM_ERROR_REPORTER` in the daemon's environment turns on opt-in error
reporting ([#794](https://github.com/shiv3/ocpp-cp-simulator/issues/794)): `sentry` (with `SENTRY_DSN`, optionally
`SENTRY_ENVIRONMENT`) or a module specifier for another adapter. Uncaught
exceptions, unhandled rejections and fatal exits are reported, with the
credentials the redaction recognises scrubbed (an unlabelled one in an error
message is not); an unhandled rejection still exits the daemon with code 1.
A second uncaught exception or unhandled rejection raised while the first
one is being flushed is printed to stderr but not reported.
It does not reach the console the daemon serves, whose adapter is fixed when
the UI is built (`VITE_ERROR_REPORTER`). Details: [Error reporting](../concepts/error-reporting.md).

## Docker

A `Dockerfile` and `docker-compose.yml` ship at the repo root, and a multi-arch
image is published on every push to `main` / version tag at
`ghcr.io/shiv3/ocpp-cp-simulator`. The image is the daemon with
`--http-host 0.0.0.0 --unsafe-remote --web-console` pinned in its entrypoint
(unless it runs the CLI, see [Running the CLI](docker-image.md#running-the-cli)) —
see [Docker image](docker-image.md).

## File hot-reload

`--watch` (#314) makes the daemon re-read the files it loaded when they change,
so editing a file by hand does not mean deleting and recreating a charge point.
It is **off by default**: a daemon that silently re-reads files under the
operator is surprising, and the agent-driven workflows this project is built
around go through the [control plane](../concepts/control-plane.md), where there
is nothing on disk to re-read. `--watch` serves the human editing a file.

The watcher lives in the daemon, so `--watch` **is refused outside a server
mode** (`--daemon`, `--http-port`, `--web-console`) rather than parsed and then
ignored — the same rule `--cp-count` follows (#295). It is also **refused
alongside a client mode** (`--send`, `--stop`, `--events`), even with a server
flag present: those return through the client path before any server starts,
and `--http-port` in their company names the daemon to talk to rather than a
port to listen on, so `--events --http-port 9000 --watch` would otherwise pass a
server-flag-only check and still be ignored.

What is watched — and only these, because these are the only paths the daemon
reads and then keeps a copy of:

| File                               | Reached by                                                                                            | What a reload does                                                                                                                                                                                                                                                                 |
| ---------------------------------- | ----------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `idTagPool.file` on a charge point | `cp.create` / `cp.update` / `cp.create_many`, and a `--state-db` restore of any of them               | Replaces the pool **live** on every charge point that was created from that path. The next session draws the new tags. Entries may be strings or `{ "idToken", "type"? }` objects ([control plane](../concepts/control-plane.md#idtag-pool)); a changed `type` counts as a change. |
| A scenario file                    | `--scenario`, `--scenario-template-file`, and the `load_scenario { file }` / `run_scenario_file` RPCs | Replaces the definition **under the same scenario id**, unless the connector is mid-session _or_ that scenario's own run is in flight — either one holds the reload; see the rules below.                                                                                          |

The rules, in the order they bite:

- **`applied` is a claim about durable state.** With `--state-db` a scenario
  reload is announced only once its write to the `scenarios` table has settled;
  a reload whose write fails is reported **`rejected`**, and the definition
  stays live until the daemon restarts. An idTag pool is persisted **before**
  the live pool is touched, so a charge point whose write fails is left
  untouched, live and stored alike.
- **The duplicate-bytes baseline means "everyone has these".** A watched idTag
  file's cached copy records the bytes every charge point drawing from that path
  currently holds — not the bytes of the last reload that landed somewhere. It
  advances only when they all agree, and is dropped outright when a parse or an
  apply fails.
- **A partly-applied idTag reload drops the baseline and repairs on the next
  event, not by itself.** The apply loop keeps going after one charge point
  throws, so a failed reload means _somewhere between none and all_ of them
  changed. With no baseline the operator's next save — **including a revert to
  the previous bytes** — is judged afresh. Until that save, or a restart, the
  fleet can hold two different pools from one path.
- **Debounced.** The watch waits 200 ms after the last event, then reads once.
  Identical bytes are not a reload and produce no event.
- **A malformed or unloadable file never lands.** The reload path runs the load
  path's own checks — including the hard gate `loadScenario` applies to every
  definition it accepts — **before** a reload is accepted for deferral, so a
  file that lost a required field is `rejected` outright rather than held with
  its bytes recorded as the baseline. The previous good copy stays in place. A
  reload the control plane could not announce is refused the same way: what is
  checked is the resulting `scenario-definitions-changed` snapshot (1 000
  definitions of at most 256 KiB each), so an oversized _sibling_ can refuse a
  small edit, and the rejection names the scenario id at fault.
- **An accepted reload always ends in `applied` or `rejected` — never neither.**
  A hold is released when the session ends, when the scenario's run settles,
  when a `cp.update` rebuild completes — and, as a backstop that depends on none
  of those, on **any connector status transition**.
- **A replaced run still settles its own connector.** The incoming run owns the
  executor slot, the run id and the transcript; the connector-scoped artifacts
  are owed by the run that is **ending**, because nothing else will clear them.
  The scenario position is claimed by acquisition — except where it belongs to a
  run that is still going, which the acquiring run leaves alone. The EV settings
  override is released by the run that **actually applied** it and by no one
  else, so a definition that is installed but has not run releases nothing.
  _Limitation:_ there is one scenario position per connector in memory and one
  `connector_runtime` row on disk, so two concurrent runs on a connector share
  one checkpoint and the last writer wins.
- **A hold is never left waiting on something that is gone.** Removing the
  connector reports the hold **`rejected`**, naming it, and stops watching the
  file; removing the charge point drops the registration and its stored row. A
  session that never ran does not close the gate at all.
- **A reload never mutates a charge point mid-session.** A scenario reload for a
  connector with an open transaction, or for a scenario whose run is in flight,
  is _held_ — not dropped — and installed when that session ends or the run's
  cleanup completes, whether it finished, errored or was stopped by hand. It is
  never installed from inside the call that released it. An idTag pool is exempt
  by construction: it is drawn from once per session.
- **Removing or replacing a scenario drops its watch**, through every path that
  takes a definition away (`remove_scenario`, an inline `load_scenario` under
  the same id, `scenario.definitions.delete`, a `scenario.definitions.replace`
  upload). A scenario the charge point no longer holds is **never re-created**
  by an edit.
- **A scenario keeps the connector it was loaded onto, and the id it was loaded
  under.** An edited `id` in the file is ignored. The target is _re-derived_ on
  every reload behind a startup flag and _pinned_ to what the load installed
  behind `load_scenario { file }` / `run_scenario_file`: a reload replaces a
  definition, it never moves a scenario.
- **At most one startup scenario option.** `--scenario`, `--scenario-template`
  and `--scenario-template-file` each load a definition onto every selected
  connector, so passing two is refused — at parse time, with a message naming
  the flags it cannot reconcile — rather than silently ranked.
- **A startup scenario never outlives its configuration** (#338). With
  `--state-db`, each row a startup flag creates records what generated it —
  `--scenario=<path>`, `--scenario-template-file=<path>` or
  `--scenario-template=<id>` in `scenarios.startup_source` (schema v18). On
  every boot, before the watches are restored and before any charge point
  dials, each restored charge point loses the marked rows this boot's flags do
  not call for: a connector `--scenario-connector` no longer names, a file
  whose own `id` changed, a switched or dropped flag, a charge point no longer
  in the bootstrap fleet. When the flag's file cannot be read, or the template
  id is unknown, nothing is removed on the fleet's charge points.
  - **A row without provenance is never removed**: anything loaded over the
    control plane or the console under an id no flag created, a console
    upload replacing a connector's set, and a row written before v18. A flag
    that loads over such a row — a charge point's seeded
    `essential-cp-behavior-c<n>`, an operator's scenario under the same id —
    replaces its definition but leaves it user-authored, so a later boot
    without the flag keeps it. The flip side: a stable startup row written by
    a pre-v18 build (`<base>-c<n>`, #314) stays user-authored too, and is not
    pruned when a later boot narrows the flags; remove it once with
    `remove_scenario`.
  - **Clock-suffixed instances of older builds are replaced, not kept beside**:
    the v18 migration records `<base>-c<n>-<epoch ms>` (`--scenario`, through
    `0f6f951`) and `<template>-<cpId>-c<n>-<epoch ms>-<suffix>` (template
    instances, through v0.9.0) as `legacy:<base>`, matched exactly on a 13+
    digit epoch. Such a row goes on the first boot whose flags install
    `<base>-c<n>` or `<base>` on that connector, and stays while nothing
    replaces it.
  - A marked row keeps its provenance through a re-save under the same id (a
    `--watch` reload, a `load_scenario` over it) and loses it only with the
    row: an id a flag created is the flag's.
- **Blueprints are not watched; the file a blueprint names is.** A blueprint
  lives in the `blueprints` table (#297 declined a watched blueprint file
  deliberately), so a `blueprint.save` edit never reaches a charge point that
  already exists. Its `params.idTagPool.file` is a different matter:
  `cp.create_many { blueprintId }` spreads the blueprint's `params` into the
  same create body a plain `cp.create` uses, so a charge point instantiated
  from a blueprint records that path as its own `idTagFile` and is watched and
  reloaded **live**, exactly like one created by hand. Every path that sets a
  charge point's init block registers the file — `cp.create`, `cp.create_many`
  (with or without a blueprint), `cp.update` and a `--state-db` restore; a pool
  given inline as `idTagPool.tags` has no file and is never reloaded.
- **Watching degrades, it never fails to start.** Where `fs.watch` cannot be
  established the daemon logs one line and carries on unwatched. Degraded is
  never _worse_ than unwatched: a charge point being reconciled is measured
  against the **file on disk**, never against the bytes of the last reload.
- **ConfigMap mounts and symlinks are covered at every hop.** A projected
  volume's `..data` rotation is a rename that re-checks every tracked file in
  that directory, and a symlink is watched at the directory of every hop of its
  chain (capped at 8), not only at its ends — see the table below.

Why each of those is shaped the way it is, what the simpler version of it got
wrong, and what is deliberately still not covered:
[File hot-reload](../concepts/file-hot-reload.md).

### Which layouts `--watch` supports

Assembled here because it was previously spread across the rules above and a
reader deciding whether `--watch` works for their deployment should not have to
reconstruct it.

**Every `Yes` row is pinned by a test that fails if that row's mechanism is
removed** — the rule this table earned the hard way, twice: a row claiming a
layout works is a contract, and one written ahead of its test was found false
within two rounds. Where a row is `No`, the last column says what to do instead.

| Layout                                                                           | Supported | How, or why not                                                                                                                                                                                                                                                         |
| -------------------------------------------------------------------------------- | --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A plain file, edited in place                                                    | Yes       | Directory watch, filtered by basename.                                                                                                                                                                                                                                  |
| A plain file, saved by write-then-rename (most editors)                          | Yes       | The directory watch survives the rename; a rename naming the temp file re-checks every tracked file in that directory.                                                                                                                                                  |
| A symlink whose **target is edited in place**                                    | Yes       | The target's directory is watched as well.                                                                                                                                                                                                                              |
| A symlink that is **repointed** (Kubernetes projected volume)                    | Yes       | The `..data` rename re-checks every tracked file, and the target is re-resolved on that event.                                                                                                                                                                          |
| A symlink **chain**                                                              | Yes       | Every hop's directory is watched, not just the far end — so a link in the middle being repointed is seen, and so is a target created past the first missing hop. Capped at 8 hops.                                                                                      |
| A symlink whose **target is deleted and recreated**                              | Yes       | The target's directory watch is **kept** while the link is broken — `readlink` still answers when `realpath` does not — so the recreation, which fires only there, is seen.                                                                                             |
| A **broken** symlink whose target's **directory exists**, or a symlink **cycle** | Yes       | Same mechanism, and through the whole chain: every hop up to and including the first one that does not exist has its directory watched, so the file appearing there is seen. Not treated as a degraded filesystem, so it does not consume the one-off degradation line. |
| A broken symlink whose target's **directory does not exist yet**                 | **No**    | There is nothing to open a watch on, so the entry stays unwatched and the directory appearing later fires only in an ancestor nothing is watching. **Instead:** create the directory before starting the daemon — it may stay empty — or restart once it exists.        |
| An **intermediate** link of a chain repointed                                    | Yes       | That is a rename in the directory holding that link, which is watched like every other hop. Unlike an _ancestor_ repoint, no directory is replaced, so no watch has to be reopened.                                                                                     |
| A file under a symlinked ancestor that **stays put**                             | Yes       | Nothing extra needed — `fs.watch` resolves the directory it is given.                                                                                                                                                                                                   |
| A file under an ancestor symlink that is **repointed** (`current` → `v2`)        | **No**    | The event fires in the ancestor's _parent_, and the directory watch is bound to the old directory's inode — this is the replaced-directory limitation below. **Instead:** point the flag at the stable path inside the release directory, or restart after the swap.    |
| A file on a filesystem where `fs.watch` does not work                            | No        | One log line, then the daemon carries on unwatched. See the degradation rule above. **Instead:** reload through the control plane (`load_scenario`, `cp.update`).                                                                                                       |
| The **watched directory itself** replaced (deleted and recreated)                | No        | `fs.watch` binds to an inode; the watcher stays open and delivers nothing. Not distinguishable from a quiet file without polling. **Instead:** restart the daemon after replacing it.                                                                                   |
| A **`subPath`** ConfigMap mount                                                  | No        | Kubernetes does not propagate updates into a `subPath` at all — there is nothing to watch. **Instead:** mount the whole volume, where the projected-volume rotation above works.                                                                                        |

- **Known limitation: a watch lives as long as the directory it was opened on.**
  `fs.watch` binds to an inode. If the _directory_ holding a watched file is
  itself replaced — deleted and recreated, or a bind-mount swapped underneath —
  the watcher stays open, reports no error, and delivers nothing. It is the one
  remaining shape in which watching looks healthy and is not, and it cannot be
  distinguished from a quiet file without polling. Two deployments meet it: a
  `subPath` ConfigMap mount, where Kubernetes does not propagate updates at all
  and there is nothing to watch in the first place, and a re-created mount. Mount
  the whole volume rather than a `subPath` and the projected-volume rotation
  above works.

Every reload pushes a `file-reload` event on the control plane carrying
`target`, `path`, `cpId`, `connectorId`, `scenarioId` and an `outcome` of
`applied`, `deferred` or `rejected` — see
[Control plane → Event push and rooms](../concepts/control-plane.md#event-push-and-rooms).
A **scenario** reload additionally pushes the ordinary
`scenario-definitions-changed` update for that connector, because the console's
scenario editor subscribes to the `scenario-definitions` scope and would
otherwise keep showing the graph the daemon had stopped executing. Those
definitions are the connector's live runtime set, not a read-back of the
scenario repository — a daemon without `--state-db` has no repository content,
and the persist behind a reload is a background write. The daemon also logs each
reload to stderr with a `[watch]` prefix. Every string in that event is clamped to the
envelope's own bound as the event is built, not only checked by the schema: a
field that fails validation takes the whole push with it and the failure is
merely logged, so an unbounded value turns a correct rejection into silence. A
file-loaded definition's `id` is whatever the file says, and one over 64 KiB
quoted into a rejection message did exactly that. A scenario **id** is bounded at the point a
definition is loaded — by the same constant the event field uses — because a
definition read from a file passes through none of the object schemas that bound
an id arriving over RPC, and an id past that length loaded fine and then made
every event naming it unsendable. A rejected reload reports
**which file** failed and never what was in it — the runtime's own parser message
quotes the offending bytes, and the control plane is not a place to echo an
operator's file. See
[Access control → Event scopes are not an authorization boundary](../concepts/access-control.md#event-scopes-are-not-an-authorization-boundary).

How a watched file's origin survives a daemon restart — the persisted
`id_tag_file` / `watched_scenario_files` rows, the two-pass restore and the
startup-flag ordering — is on
[File hot-reload → What survives a restart](../concepts/file-hot-reload.md#what-survives-a-restart).

## Limits & Roadmap

- Current: one Socket.IO connection per client, `rpc` ack for commands, `event`
  push for CP and registry updates, and TCP-only daemon control.
- Removed: REST control endpoints, native WebSocket event streams, and the
  Unix-domain socket control listener.
- Future: bearer token auth or mTLS can be added at the HTTP/socket boundary
  without changing CP command method names.
- Shipped: bulk CP creation, multiple supervision URLs, CP blueprints, the
  metrics endpoint, an idTag pool, seeded background traffic, `--watch` file
  hot-reload (#295–#300, #314) and the scale benchmark below (#302), whose
  first [measured ceiling](#measured-scale-ceiling) is recorded (#626). Planned:
  a charging-curve EV model. See
  [Fleet, load and observability roadmap](../analyses/fleet-load-and-observability-roadmap.md)
  for the full sequencing.

### Measured scale ceiling

There is **no hard cap on how many charge points one daemon can hold** — every
CP runs on the single Bun event loop, so the real limit is wherever per-CP
scheduling and OCPP call handling start visibly slowing every CP down, not a
number the code enforces (`cp.create_many`'s own `CP_CREATE_MANY_MAX` of 200
is a per-_call_ batch limit, not a fleet-size limit — see
[Control plane → `cp.create_many`](../concepts/control-plane.md#cpcreate_many--the-batch-fields)).

[`scripts/bench/fleet-bench.ts`](../../scripts/bench/README.md) measures where
that starts happening: it grows a fleet against a real CSMS via
`cp.create_many`, drives heartbeats (and, optionally, a start/stop transaction
cycle — the two axes the issue asked for) at a configurable rate, and reads
this page's [`/metrics`](#metrics) endpoint before and after each step to
report N vs. p50/p95 OCPP CALL round-trip latency, plus abandoned calls
(`ocppcp_ocpp_call_timeouts_total`), CALLERRORs and reconnects as sharper knee
signals than latency alone. See the script's README for the exact method
(settle, warm up for one CALL watchdog plus the stagger ramp, then delta
between two cumulative scrapes, with linear bucket interpolation for the
quantiles) and its limitations. `--ocpp-version` selects what the fleet
speaks (`OCPP-1.6J` by default, or `OCPP-2.0.1` / `OCPP-2.1`); on 2.x the
bench still prints `n/a` in its timeout column rather than reading the counter
(the daemon now counts 2.x timeouts, see [Metrics](#metrics); the bench has not
been updated to use that). It refuses to run against a daemon that
already holds charge points, because `/metrics` has no `cpId` label and their
traffic would land in the same histogram as the bench fleet's. `--allow-existing`
waives that refusal — but only up to 1000 pre-existing charge points, above
which the preflight refuses by name: the bench's `events.subscribe` ack carries
the daemon's whole registry through the control plane's `ARRAY_1000` cap
whatever scope it asks for, so the subscription the run depends on cannot be
established at all. Every row of an `--allow-existing` run is marked `est` in
its `conn.src` column: with no `cpId` label the connected count can only be a
daemon-wide gauge minus a preflight baseline, and a bystander's churn moves that
in either direction undetectably. The latency numbers are unaffected — what
cannot be attributed is the fleet size they are reported against. Its
`--heartbeat-interval` is a **contract**: the run drives heartbeats at that
cadence for its whole length, including across reconnects, by reapplying
`start_heartbeat` after every accepted boot (the `boot_notification` event
with `status: "Accepted"`, #395) — `onBootNotificationResult`
otherwise reinstalls the CSMS's `BootNotification.conf` interval, and reconnects
are exactly what start happening near the knee. See
[Source: bench README](../sources/bench-readme.md) for what that does and does
not cover, including what the reapplication itself costs the measurement (one
control-plane RPC per accepted boot, paced inside the socket pool's existing
ceiling). The contract is audited per row in the `hb.load` column, which reads
`set` only when all three of its preconditions hold — the initial arm
succeeded, every reapplication succeeded, and the event socket driving them is
still up — and `drift` for anything it cannot establish. **Whether that moves the knee is a stated limitation, not pending
work**: one RPC per accepted boot is measured, the residual's bound is
argued from the pool's 640 RPC/s ceiling, and settling it needs a sweep against
a real CSMS at fleet size run with and without the reapplication — the same
missing ingredient as the number this section is waiting on. Every result file
already carries the counters that would settle it. The
same README also states the teardown ceiling an operator meets on Ctrl-C:
about ten and a half minutes worst case on OCPP 1.6, and only against a daemon
that is answering but has not finished creating.

Teardown's ordering is tested against a **slow** mock CSMS by
`scripts/bench/fleetBench.slowpath.test-bun.ts` (#330), run by
`bun run test:bench-slow` in its own CI job (`bench-slow`, beside `test`; about
56s locally) rather than inside `test:bun`. It pins settling in-flight cycles
before closing transactions, for each cycle's own bound, the retirement branch
the re-stop of a cancelled hold and the re-stop list keeping an acked stop;
several cases shorten deadlines through
test-only `FLEET_BENCH_TEST_*` variables that are not flags. A socket.io relay
in front of the daemon holds chosen RPC requests (#523), which pins the RPC
stage of the cycle bound, teardown's wait for an in-flight `cp.create_many` and
the reconciliation of ids one registered past its client deadline — see [Source: bench README](../sources/bench-readme.md).

#### Result: first measured ceiling (#626, 2026-11-08)

**Environment.** One Cloudflare Container (Linux 6.18 microvm), AMD EPYC
reported as 8 cores but **limited to 4 CPUs** by the container, 12 GiB RAM,
`bun 1.3.14`, a daemon built from `main` at `9dbfd4c8`
(`bun apps/cli/src/main.ts --http-port 9700 --metrics --metrics-no-auth`,
default logging to a file). The CSMS was
[`scripts/bench/mockCsmsServer.ts`](../../scripts/bench/mockCsmsServer.ts), an
auto-acking mock in its own process on loopback, so the latencies below are the
daemon's, not a CSMS's, and the run says nothing about a real CSMS's handshake
or schema checks. `fleet-bench.ts` ran on the same machine, so **the daemon,
the CSMS and the load generator shared the 4 CPUs**. The machine was **not
idle**: other tasks ran on it throughout, with a load average of 3 to 7.4 on
the 4 CPUs. Treat every figure as a **lower bound** of what a dedicated host
gives; the p95 of the lightly loaded steps is noisy for the same reason (10 to
53 ms for the same work). `ulimit -n` was raised to 65536 on the daemon and the
CSMS (see below). OCPP 1.6J, `--duration 30`, `--heartbeat-interval 5`, default
warmup, fleets grown in place.

**Idle axis** (`--tx-interval 0`; heartbeat every 5 s; `--counts 500,1000,1500,2000`):

| N    | calls (30 s) | p50 | p95  | timeouts / errors / reconnects |
| ---- | ------------ | --- | ---- | ------------------------------ |
| 500  | 3018         | 6ms | 32ms | 0 / 0 / 0                      |
| 1000 | 5871         | 9ms | 46ms | 0 / 0 / 0                      |
| 1500 | 9000         | 6ms | 18ms | 0 / 0 / 0                      |
| 2000 | 11897        | 7ms | 53ms | 0 / 0 / 0                      |

A second run of N=2000 alone gave p50 6 ms, p95 21 ms and the daemon at a
median of about 46% of one core (peak 89% while the fleet was being created). **No knee up to 2000 idle charge points**, the most one
`fleet-bench.ts` entry can create (`--counts` entries are capped at 2000). The
idle ceiling is therefore **above 2000**; the run could not say by how much.

**Active axis** (`--tx-interval 15`, one start/stop cycle per charge point
every 15 s on connector 1; `--counts 250,500,1000,1500,2000`):

| N    | calls (30 s) | calls/s | p50 | p95  | timeouts / errors / reconnects |
| ---- | ------------ | ------- | --- | ---- | ------------------------------ |
| 250  | 4500         | 150     | 5ms | 14ms | 0 / 0 / 0                      |
| 500  | 9002         | 300     | 5ms | 10ms | 0 / 0 / 0                      |
| 1000 | 18003        | 600     | 5ms | 10ms | 0 / 0 / 0                      |
| 1500 | 27008        | 900     | 5ms | 10ms | 0 / 0 / 0                      |
| 2000 | 36050        | 1200    | 5ms | 10ms | 0 / 0 / 0                      |

Flat latency, but the daemon used about 80 to 100% of one core in the last two
steps (peaks to 138% in the step transitions, when Bun's other threads run),
so the single event loop was close to full at N=2000. To find where it fills,
the same axis ran with a 5 s cycle (`--tx-interval 5`, `--counts 500,1000,1600`;
`hb` columns are `-` because transactions suppress the idle heartbeat):

| N    | calls (30 s) | calls/s | p50   | p95   | unconf.tx | timeouts / errors / reconnects |
| ---- | ------------ | ------- | ----- | ----- | --------- | ------------------------------ |
| 500  | 21016        | 700     | 5ms   | 10ms  | 0         | 0 / 0 / 0                      |
| 1000 | 42578        | 1420    | 22ms  | 179ms | 0         | 0 / 0 / 0                      |
| 1600 | 44215        | 1470    | 1.37s | 2.39s | 1303      | 0 / 0 / 0                      |

**The knee and the ceiling.** On this machine and under this load, active
traffic runs flat to about **1,200 OCPP calls/s** (2000 charge points on a 15 s
cycle, or 500 on a 5 s one), turns visibly slower at about **1,400
calls/s** (N=1000 on a 5 s cycle: p95 179 ms) and **stops following the
offered load at about 1,450 calls/s**: at N=1600 the offered load was about
2,250 calls/s (the N=500 and N=1000 rate per charge point, times 1,600) and
1,470 were answered, p50 reached 1.4 s and 1,303 transactions were left
unconfirmed.

**Which process limited it was not isolated.** The daemon, the mock CSMS and
`fleet-bench.ts` shared 4 CPUs with other work (load average 3 to 7.4), one
30 s run per step, and no per-process CPU was recorded for the 5 s steps. The
daemon's own signal, a single loop at 100% of one core, is therefore not shown
for the step that stopped following the load. The call duration includes the
mock's turnaround, and `unconf.tx` is counted by the load generator's
watcher, which receives the daemon's full `"*"` event stream on the same host
(that subscription is part of the daemon load being measured). So the data
cannot tell daemon saturation from CPU starvation or a lagging mock or bench.
N=1600 at `--tx-interval 5` is also the most the bench pool sustains
(`320 × tx-interval`). Read **about 1,450 calls/s** as what this setup
(daemon, mock and bench on a busy shared host) reached, not as the daemon's
own limit. In terms of fleets, that is roughly **2,000 charge points cycling a transaction
every 15 s**, or **about 1,000 on a 5 s cycle**, and **more than 2,000 idle**
ones, for this setup. Resident memory was 0.7 GiB at 2000 idle charge points on a fresh daemon, 1.5
GiB at the end of the 2000-charge-point active sweep and 2.1 GiB after four
sweeps in the same process, so memory is not the limit on 12 GiB. No run showed
`ocppcp_ocpp_call_timeouts_total`, CALLERRORs or reconnects above zero: the
signal is latency and unconfirmed transactions, not failure.

**A file-descriptor limit looks like a ceiling and is not one.** The first idle
run, with `ulimit -n` at the container's hard limit of 1024, stopped at 999
connected charge points at N=1000 and 2000 (`unsettled` 1 and 1001), with p50
6 ms: a descriptor limit on the daemon or the CSMS, not the event loop.
Raise it for both processes before a sweep past 900 (the bench README says
how). The figures above are from the rerun.

**Limits of this result.** One machine, one run per axis, a mock CSMS, a
shared and busy 4-CPU host, 1.6J only, 30 s windows. It bounds the single
event loop from below; it is not a capacity plan for a host of your own. To
repeat it:

```sh
ulimit -n 65536
bun scripts/bench/mockCsmsServer.ts &                               # prints the ws:// URL
bun apps/cli/src/main.ts --http-port 9700 --metrics --metrics-no-auth &
bun scripts/bench/fleet-bench.ts --csms-url <that URL> --daemon-url http://127.0.0.1:9700 \
  --counts 500,1000,1500,2000 --duration 30                         # idle
bun scripts/bench/fleet-bench.ts ... --counts 250,500,1000,1500,2000 --tx-interval 15   # active
bun scripts/bench/fleet-bench.ts ... --counts 500,1000,1600 --tx-interval 5             # saturating
```

**Worker model.** Whether this number justifies a worker model
([5b](../analyses/fleet-load-and-observability-roadmap.md#5b-worker-model-conditional))
is **under consideration**, tracked in a separate issue (see the follow-up
issue). Nothing is built; the roadmap lists what the measurement does and does
not show.
