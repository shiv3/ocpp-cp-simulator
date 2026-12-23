---
title: Docker image
type: entity
summary: "`ghcr.io/shiv3/ocpp-cp-simulator` — a Bun-based container bundling the daemon and the web console, with a `/data` state volume, semver / sha tags, compose recipe and structured-log piping."
sources:
  - Dockerfile
  - docker-compose.yml
  - .github/workflows/docker-publish.yml
  - .github/workflows/ci.yml
  - action.yml
  - .tool-versions
  - docker/
  - bunfig.toml
  - "issue #346"
  - "issue #886"
related:
  - ../concepts/error-reporting.md
  - cli.md
  - daemon.md
  - web-console.md
  - ../concepts/state-persistence.md
  - ../concepts/log-format.md
  - ../concepts/access-control.md
  - ../sources/reverse-proxy-sso-example.md
  - ../analyses/testing-strategy.md
updated: 2026-12-24
---

# Docker image

The image bundles **both** the [daemon](daemon.md) and the React
[web console](web-console.md) in a single Bun-based container. `--web-console`
is enabled by default, so opening the published port in a browser gives you the
full UI talking to the Socket.IO control plane on the same origin.

Hosted images live at **`ghcr.io/shiv3/ocpp-cp-simulator`** (built by
[`.github/workflows/docker-publish.yml`](../../.github/workflows/docker-publish.yml)
on push to `main` and on `v*` / `cli-v*` tags). Every pull request also
builds the image for one arch, starts it with a charge point and waits for the
health path and the daemon's `Bootstrapped CP` log line (`docker-build` job in
[`ci.yml`](../../.github/workflows/ci.yml)), so a build or boot problem in the
image fails on the pull request rather than on the first `main` build after
merge (#302 is the case that slipped through before this guard).

## Image tags

| Tag                      | Moves?    | Use it for                                                                                                  |
| ------------------------ | --------- | ----------------------------------------------------------------------------------------------------------- |
| `latest`                 | mutable   | Bleeding edge — tracks the newest `main` build.                                                             |
| `main`                   | mutable   | Same as `latest`; explicit about the source branch.                                                         |
| `sha-<short>`            | immutable | Pin to one exact branch commit (`main` or a published feature branch) — always the un-stamped branch build. |
| `X.Y.Z` (e.g. `1.2.3`)   | immutable | **Reproducible release pin** — recommended for IaC / production.                                            |
| `X.Y` (e.g. `1.2`) / `X` | mutable   | Auto-track patch / minor releases within a version line.                                                    |

The `X` tag is published from major 1 on: a `v0.Y.Z` release has `0.Y.Z` and `0.Y`, and no `0`.
Semver tags are published when a `vX.Y.Z` git tag is pushed (the same tag that
cuts the [desktop-app release](../../.github/workflows/release.yml)). For
production, pin to a full `X.Y.Z` (or a digest) rather than `latest`/`main`:

```sh
docker pull ghcr.io/shiv3/ocpp-cp-simulator:1.2.3
```

> **Why `X.Y.Z` and `sha-<short>`/`latest` digests differ for the same commit:**
> a release-tag build stamps the semver into `package.json` before building so
> the CLI and the web console's footer report the real version, then rebuilds the
> image. The stamped bytes make it a different image (different digest) from
> the `main` build of the same commit — expected, not a packaging error.
> `sha-<short>` always refers to the un-stamped branch build.

### Version reported by a build

The web console's footer label and the daemon's version (`/v1/healthz`,
`server.info`, MCP, `scenario_report`) follow one rule
(`packages/contracts/src/buildVersion.ts`):

| Build                                                      | Reports      |
| ---------------------------------------------------------- | ------------ |
| `vX.Y.Z` tag (stamped `package.json`)                      | `X.Y.Z`      |
| Branch image (`main`, `latest`, `sha-<short>`)             | `<sha7>-dev` |
| Built from source with `APP_COMMIT=<sha>` (arg or compose) | `<sha7>-dev` |
| Built from source without it                               | `local-dev`  |

`docker-publish.yml` passes `APP_COMMIT=${{ github.sha }}` on every build; the
stamped semver wins on a tag build. The Dockerfile feeds the build arg to the UI
stage (Vite bakes it into the bundle) and re-exports it as a runtime env for the
daemon, which runs from the CLI bundle without `.git`. A deployment that builds its own
image must pass the build arg: a runtime `-e APP_COMMIT=…` alone changes the
daemon but not the UI bundle, which is fixed at build time.

The build needs `GITHUB_TOKEN` set to a token with `read:packages`; see
[Building locally](#building-locally).

```sh
docker build --secret id=github_token,env=GITHUB_TOKEN \
  --build-arg APP_COMMIT=$(git rev-parse HEAD) -t ocpp-cp-sim .
```

A tag build ends by asking the registry for every tag it just pushed and
comparing each one's manifest digest against the digest that build produced
(#287). Publishing and _having published_ are different facts, and only the
second is what a release note's `ghcr.io/shiv3/ocpp-cp-simulator:X.Y.Z` line
promises: `0.7.6` shipped notes naming an image whose build had failed, and
`0.7.1` was never republished at all.

Existence alone would not have been enough. `X` and `X.Y` are moving tags
that already point at the previous release, so a run that pushed nothing
would still resolve them — and report success while the aliases served the
old image. A missing tag, or one left behind on an earlier release, is now a
red release job rather than something a registry query turns up later.

## Quick start

```sh
# Pull the latest published image
docker pull ghcr.io/shiv3/ocpp-cp-simulator:latest

# Run with an ephemeral state DB (state wiped on container exit)
docker run --rm -p 127.0.0.1:9700:9700 \
  -e STATE_DB=:memory: \
  ghcr.io/shiv3/ocpp-cp-simulator:latest \
  --cp-id CP001 --connectors 2 \
  --ws-url wss://example.invalid/chargepoint/

# Open the bundled UI
open http://localhost:9700/
```

## Persistent state

The image declares `/data` as a managed volume and the entrypoint bakes in
`--state-db ${STATE_DB}` (default `/data/state.db`). To survive container
restart/recreate, mount a host directory or named volume there:

```sh
# Host bind mount — easy to inspect with sqlite3
mkdir -p ./.state
docker run --rm -p 127.0.0.1:9700:9700 \
  -v "$PWD/.state:/data" \
  ghcr.io/shiv3/ocpp-cp-simulator:latest \
  --cp-id CP001 --connectors 2 \
  --ws-url wss://example.invalid/chargepoint/

# Inspect the persisted state
sqlite3 ./.state/state.db ".tables"
# blueprints           charge_point_state   charge_points        charging_profiles
# charging_sessions    configuration        connector_runtime    connector_settings
# kv                   logs                 pending_messages     scenario_runs
# scenarios            schema_meta          vehicle_profiles     watched_scenario_files
```

The state DB holds each charge point's CSMS credentials (the 1.6
`AuthorizationKey` and the Basic Auth password) **in plain text**. The image
creates a new `state.db` with mode `0600`, owned by the container user, so on a
bind mount the host user may need `sudo` or a matching `--user` to read it with
`sqlite3`. Treat the volume as a secret and do not attach `state.db` (or its
`-wal` file) to a bug report. An existing file keeps its mode; see
[State persistence](../concepts/state-persistence.md#the-db-holds-credentials).

Or use a named volume for cross-machine portability:

```sh
docker volume create ocpp-state
docker run --rm -p 127.0.0.1:9700:9700 -v ocpp-state:/data ghcr.io/shiv3/ocpp-cp-simulator:latest …
```

To opt out of persistence entirely:

```sh
docker run -e STATE_DB=:memory: ghcr.io/shiv3/ocpp-cp-simulator:latest …
```

See [State persistence](../concepts/state-persistence.md) for the table catalog
and the `state.reset` RPC used by the Reset action.

## docker-compose

[`docker-compose.yml`](../../docker-compose.yml) at the repo root wires the
persistent volume + sensible defaults:

```sh
# Bring it up (binds ./.state on the host); the build needs GITHUB_TOKEN,
# see Building locally
export GITHUB_TOKEN=${GITHUB_TOKEN:-$(gh auth token)}
docker compose up --build

# Override CP / CSMS / port via env
HTTP_PORT=5172 CP_ID=my-cp CONNECTORS=5 \
  WS_URL=wss://csms.example.com/chargepoint/ \
  docker compose up --build
```

Variables read by the compose file (all optional):

| Variable      | Default                              | Purpose                                                                                                                                                                                                                                                                                        |
| ------------- | ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `HTTP_PORT`   | `9700`                               | Host port forwarded to the container's port 9700                                                                                                                                                                                                                                               |
| `HTTP_BIND`   | `127.0.0.1`                          | Host address the port is published on. `0.0.0.0` publishes it on every interface; the daemon in the container takes control-plane calls without authentication, so pair that with web-console Basic Auth or a trusted network                                                                  |
| `CP_ID`       | `cp1`                                | Bootstrap charge point id                                                                                                                                                                                                                                                                      |
| `CONNECTORS`  | `1`                                  | Number of connectors                                                                                                                                                                                                                                                                           |
| `WS_URL`      | `wss://example.invalid/chargepoint/` | CSMS WebSocket URL                                                                                                                                                                                                                                                                             |
| `STATE_DB`    | `/data/state.db`                     | SQLite path inside container                                                                                                                                                                                                                                                                   |
| `HEALTH_PATH` | `/v1/healthz`                        | Daemon health endpoint path. Compose passes it both as `--build-arg` (baked into the UI bundle as `VITE_HEALTH_PATH`) and as a runtime env (forwarded to `--health-path`). Set both sides when a fronting proxy reserves the default — e.g. Cloud Run / GFE returning 404 on the default path. |
| `APP_COMMIT`  | _(empty)_                            | Build arg only: the commit being built, so the UI and daemon report `<sha7>-dev` instead of `local-dev` (see [Version reported by a build](#version-reported-by-a-build)).                                                                                                                     |

The compose file also includes a commented `--cors-origin ${CORS_ORIGIN}` block.
Uncomment it when the console is reached from another origin or behind a
reverse proxy; otherwise the image's `0.0.0.0` bind uses the safe `same-origin`
policy. See [Access control → CORS](../concepts/access-control.md#cors).

## Mounting a scenario template

```sh
docker run --rm -p 127.0.0.1:9700:9700 \
  -v "$PWD/.state:/data" \
  -v "$PWD/docs/examples/scenarios:/scenarios:ro" \
  ghcr.io/shiv3/ocpp-cp-simulator:latest \
  --cp-id CP001 --ws-url wss://example.invalid/chargepoint/ \
  --scenario-template-file /scenarios/demo-charging.json \
  --scenario-connector all
```

The bundled example files are described in
[Example scenarios](../sources/example-scenarios.md).

## Structured logs

Pass `--log-format json` (or set `STATE_DB=...` plus the flag) to switch every
line on stderr — including `[server] xxx` setup chatter — to JSON Lines. Lines
out of the daemon, rows in the `logs` table, and the JSON-Lines file produced
by the browser's **Download Logs** button all share the same shape, so one
`jq` pipeline consumes all three:

```sh
docker run --rm -p 127.0.0.1:9700:9700 \
  -v "$PWD/.state:/data" \
  ghcr.io/shiv3/ocpp-cp-simulator:latest \
  --cp-id CP001 --ws-url wss://example.invalid/chargepoint/ \
  --log-format json \
  2>&1 | jq -r 'select(.type=="WebSocket") | "\(.timestamp) \(.message)"'
```

See [Log format](../concepts/log-format.md) for the schema and the related
`logs.get` / `logs.clear` RPC methods.

## Running the CLI

The image runs the [CLI](cli.md) as well as the daemon, with no
`--entrypoint` override (#346). The entrypoint (`docker/entrypoint.sh`) chooses
by looking at the arguments:

| Arguments                                                                                    | What runs                                                                                                                          |
| -------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `--json` anywhere, or first argument `analyze`, `export-k6`, `behavior`, `cp` or `suite`     | `bun dist-cli/main.js <your arguments>`: nothing is added                                                                          |
| first argument `cli`                                                                         | the same; `cli` is dropped, so any CLI flag combination can be forced (`cli --cp-id CP1 --ws-url …` runs the REPL, not the daemon) |
| anything else, including a flag-first line such as `--cp-id cp1 --ws-url …`, or no arguments | the daemon: `--http-host 0.0.0.0 --unsafe-remote --web-console $HTTP_PORT` (+ `--state-db`, `--health-path`) then your arguments   |

`STATE_DB` and `HEALTH_PATH` apply to the daemon only. JSON mode is the
[JSON Lines protocol](../concepts/control-plane.md) on stdin / stdout, so keep
stdin open with `-i`:

```sh
echo '{"id":1,"command":"status"}' | docker run -i --rm \
  ghcr.io/shiv3/ocpp-cp-simulator:latest \
  --json --cp-id CP001 --ws-url ws://csms.example/ocpp/ --ocpp-version OCPP-1.6J
```

CLI mode runs as the user the container was started as (root by default, or
whatever `docker run --user` names): the entrypoint does not drop to `bun` and
does not `chown` anything. A host directory mounted for `--trace-output`
(`-v "$PWD/results:/trace"`) or a 0600 key / certificate file therefore works
whatever its owner, which the daemon's `bun` user (uid 1000) cannot promise. The
`HEALTHCHECK` passes without probing in CLI mode (the entrypoint leaves
`/tmp/.ocpp-cli-mode`), since there is no daemon to ask.

Behaviour change: before CLI mode, `--json` anywhere on the command line was
ignored by the image, because the daemon wins in `main.ts`, and the container
started the daemon. It now starts JSON mode, which exits 0 as soon as stdin is
closed, so `docker run -d <image> --json …` without `-i` ends immediately.

### What is in the image for a hook

The runtime stage is `oven/bun` on Alpine plus `su-exec`: `sh` and the busybox
tools (including `wget`, which the `HEALTHCHECK` uses) and `bun`. **`curl` and `jq`
are not installed**, and the image is not grown for them; a [suite hook](github-action.md#hooks)
uses `wget` or `bun -e`. The GitHub Action's self-test lists what the image has.

The container exits 0 when stdin reaches EOF. This is the supported way to
drive the simulator from a test runner such as
[open-ocpp-tck](https://github.com/juherr/open-ocpp-tck).

### Removed: `bun src/cli/main.ts` shim

Images from 0.8.0 to 0.9.x shipped `/app/src/cli/main.ts` (a one-file shim) so
that `docker run -i --entrypoint bun <image> src/cli/main.ts --json …` kept
working. open-ocpp-tck now runs the image on its own entrypoint, so the shim is
gone (#919). Images up to 0.7.12 still carry real sources. For an image
without the shim and without `--json` detection, set
`SIM_ENTRYPOINT=bun SIM_COMMAND=src/cli/main.ts` in the TCK instead.
`dockerEntrypoint.bun.test.ts` pins the argument table and, with a stub `bun`,
the run path through `docker/entrypoint.sh` (argv passthrough, JSON Lines in
and out, exit 0 on stdin EOF, SIGTERM forwarding). The `docker-build` job in
`ci.yml` runs JSON mode against the built image.

## Image details

| Aspect            | Value                                                                                                                   |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Base              | `oven/bun:${BUN_VERSION}-alpine`, `BUN_VERSION` pinned to the bun of `.tool-versions` (multi-stage build)               |
| Default user      | `bun` (non-root)                                                                                                        |
| Exposed port      | `9700`                                                                                                                  |
| Volumes           | `/data` (state DB)                                                                                                      |
| Healthcheck       | `GET $HEALTH_PATH` every 30s (default `/v1/healthz`; override via build-arg + env)                                      |
| Control plane     | Socket.IO at `/socket.io/`; REST control endpoints and the Unix-domain socket are removed                               |
| Bundled scenarios | `/app/docs/examples/scenarios/` (point `--scenario-template-file` at one of these or mount your own under `/scenarios`) |

Unless overridden, the image runs the Bun that CI tests on, not the latest
1.x: the
`BUN_VERSION` build arg defaults to the version on the `bun` line of
`.tool-versions` (1.4.3), the `docker-build` job in `ci.yml` and
`docker-publish.yml` both pass the value read from that file, and
`scripts/__tests__/bunVersionPin.bun.test.ts` fails when the `Dockerfile`
default drifts from it. `docker-compose.yml` passes no `BUN_VERSION`, so a
compose build uses the pinned default. `--build-arg BUN_VERSION=<x.y.z>`
still overrides it; Bun 1.4.4 can close a valid WebSocket connection (see
[Testing strategy](../analyses/testing-strategy.md)).

Unless it is running the CLI (see [Running the CLI](#running-the-cli)), the
entrypoint starts the daemon with
`--http-host 0.0.0.0 --unsafe-remote --web-console ${HTTP_PORT}`. The unsafe
override is required because the container intentionally binds a non-loopback
address; exposure is controlled by Docker port mapping, CORS, optional
web-console Basic Auth, and any surrounding network policy.

Notes:

- After `docker run …` open `http://localhost:9700/` to use the browser UI. It
  talks to the daemon over Socket.IO on the same origin, so CORS / dev-server
  routing is a non-issue.
- The image's `HEALTHCHECK` hits `$HEALTH_PATH` (default `/v1/healthz`), so
  `docker ps` shows `healthy` / `unhealthy` once the daemon is up.
- The examples publish the port on `127.0.0.1` only (`-p 127.0.0.1:9700:9700`,
  and `HTTP_BIND` in the compose file). A bare `-p 9700:9700` publishes it on
  every interface of the host, past most host firewalls, and the daemon in the
  container answers control-plane calls without authentication. Publish it
  wider only together with
  [web-console Basic Auth](../concepts/access-control.md#basic-auth-gate) or on
  a trusted network.
- Override the port the daemon listens on inside the container with the
  `HTTP_PORT` env var. The container-side half of `-p` must match it:
  `-e HTTP_PORT=8080 -p 127.0.0.1:9700:8080` keeps the console at
  `http://localhost:9700/` while the daemon listens on 8080 internally.

The image **doesn't** contain Vite / Tauri / dev dependencies, sources or
`node_modules`: the build stage runs `bun run build` (the web console, `dist/`, with its
`THIRD-PARTY-LICENSES.txt`, #857)
and `bun run build:cli:bun` (the CLI and daemon as one bundle,
`dist-cli/main.js`, with the notices of the packages it inlines in
`dist-cli/THIRD-PARTY-LICENSES.txt`, #870; both files end with the OCA schema attribution, #1052), and the runtime layer holds only those two, the scenario
examples and `docker/entrypoint.sh`, which starts `bun dist-cli/main.js`. That
is the same pair the npm tarball ships, so the two cannot drift apart the way
the source-based image and the tarball once did (#320); see
[What the package ships](cli.md#what-the-package-ships). The image carries one
extra directory the tarball does not, `docs/examples/scenarios/`, purely as a
convenience mount point. Because the bundle has no files beside it to
fall short, the check that matters is booting it with a charge point (the
`docker-build` job and `cliBundle.bun.test.ts` do), which is what loads the
OCPP validators and schemas.

## Building locally

```sh
export GITHUB_TOKEN=${GITHUB_TOKEN:-$(gh auth token)}   # any token with read:packages
docker build --secret id=github_token,env=GITHUB_TOKEN -t ocpp-cp-sim:dev .
docker run --rm -p 127.0.0.1:9700:9700 -v "$PWD/.state:/data" ocpp-cp-sim:dev \
  --cp-id CP001 --ws-url wss://example.invalid/chargepoint/
```

The build's `bun install` fetches the
[Open OCPP Trace SDK](../concepts/trace-format.md#reference-implementation)
(`@open-ocpp-trace/*`) from GitHub Packages, which asks for a token even for
a public package (#886). Pass any token with `read:packages` as the
`github_token` build secret, as above: the Dockerfile mounts it for that one
`RUN` step only, so it never lands in a layer or in the image history.
`docker compose up --build` forwards the `GITHUB_TOKEN` environment variable
as the same secret. Pulling the published image needs no token.

The build is fully self-contained (no host node_modules required); first build
≈ 60 s, subsequent rebuilds hit the Bun install cache for ≈ 10 s.

## Custom health-check path

The daemon's health endpoint defaults to `/v1/healthz`. Override the path when
deploying behind a reverse proxy that reserves the default — e.g. Google Front
End in front of Cloud Run returning 404 directly on certain paths before the
request reaches the container. The same value must be set both at build time
(it's inlined into the UI bundle for the browser's Remote-mode auto-detect
probe) and at runtime (forwarded to the daemon's `--health-path`):

```sh
# 1) Build with the custom path baked into the UI bundle.
docker build --secret id=github_token,env=GITHUB_TOKEN \
  --build-arg HEALTH_PATH=/internal/healthz \
  -t ocpp-cp-sim:custom-health .

# 2) Run with the same path exported as env so the entrypoint passes
#    `--health-path /internal/healthz` to ocpp-cp-sim.
docker run --rm -p 127.0.0.1:9700:9700 \
  -e HEALTH_PATH=/internal/healthz \
  ocpp-cp-sim:custom-health \
  --cp-id CP001 --ws-url wss://example.invalid/chargepoint/
```

With compose, the same `HEALTH_PATH` env on the host machine flows to both the
build args and the container env (see [`docker-compose.yml`](../../docker-compose.yml)).

## Error reporting

Opt-in error reporting ([#794](https://github.com/shiv3/ocpp-cp-simulator/issues/794)) is off in the published images. The daemon
reads its adapter and the adapter's settings at run time, the console's are
baked in at build time. With the built-in Sentry adapter:

```sh
# Daemon only: any image.
docker run --rm -p 127.0.0.1:9700:9700 -e OCPP_SIM_ERROR_REPORTER=sentry \
  -e SENTRY_DSN=https://…@….ingest.sentry.io/… \
  ghcr.io/shiv3/ocpp-cp-simulator:latest --cp-id CP001 --ws-url wss://…

# Console too: build the image with the console's adapter and DSN.
docker build --build-arg VITE_ERROR_REPORTER=sentry \
  --build-arg VITE_SENTRY_DSN=https://…@….ingest.sentry.io/… \
  -t ocpp-cp-sim:reporting .
```

`SENTRY_ENVIRONMENT` / `VITE_SENTRY_ENVIRONMENT` name the environment. What
is sent and scrubbed, and how to plug in another adapter:
[Error reporting](../concepts/error-reporting.md).

## Behind a reverse proxy

Bound to `0.0.0.0`, the daemon applies same-origin CORS, so a console published
at a public HTTPS URL 403s its own assets until the public origin is named with
`--cors-origin` or derived via `--trust-forwarded-headers`. The reasoning and
a worked nginx + Authelia compose are in
[Access control → Behind a reverse proxy](../concepts/access-control.md#behind-a-reverse-proxy-traefik-nginx-caddy-)
and [Reverse-proxy SSO example](../sources/reverse-proxy-sso-example.md).
