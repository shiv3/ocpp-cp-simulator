# OCPP CP Simulator

[![Ask DeepWiki](https://deepwiki.com/badge.svg)](https://deepwiki.com/shiv3/ocpp-cp-simulator)

OCPP 1.6J charge point simulator for **AI agent testing**, CI automation, and CSMS development. Comes with a browser UI, a headless CLI, and a Socket.IO control API that any agent or script can drive. Also speaks OCPP 2.0.1 / 2.1 (WebSocket) and OCPP 1.2 / 1.5 / 1.6S (SOAP).

| Interface   | Description                                             | Docs                                                                                      |
| ----------- | ------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| **Browser** | Web console at `/` / Tauri desktop app                  | [Web console](docs/entities/web-console.md) · [Desktop app](docs/entities/desktop-app.md) |
| **CLI**     | Headless mode for scripting, CI, and AI integration     | [CLI](docs/entities/cli.md)                                                               |
| **Server**  | Long-running Socket.IO server, multi-CP per process     | [Daemon](docs/entities/daemon.md) · [Control plane](docs/concepts/control-plane.md)       |
| **Docker**  | Pre-built image (daemon + web console) on GHCR          | [Docker image](docs/entities/docker-image.md)                                             |
| **MCP**     | `POST /mcp` tools for Claude Code and other MCP clients | [MCP endpoint](docs/entities/mcp-endpoint.md)                                             |

![Web console — a charge point charging over OCPP 1.6J against SteVe, with labels, its connector card and the message log](docs/images/web-console-overview.png)

See the [web console tour](docs/entities/web-console-tour.md) for each feature in action, with videos.

## Quick Start

```bash
# Install dependencies (Bun workspaces: npm cannot resolve the `workspace:*` dependencies)
bun install

# Browser UI (dev server)
bun run dev

# CLI / Server mode from the checkout (the installed command is `ocpp-cp-sim`, see below)
bun run cli --ws-url ws://localhost:9000/ocpp --cp-id CP001
```

### Install as a global command (`ocpp-cp-sim`; `ocpsim` and `cp-sim` are aliases)

```bash
# From the npm registry (runs on Node >= 22.13 or on Bun)
npm install -g ocpp-cp-simulator      # or: pnpm install -g
npx ocpp-cp-simulator --help          # without installing

# On a machine with Bun and no Node: the bin's shebang is `#!/usr/bin/env node`,
# so a plain `ocpp-cp-sim` fails there with "env: 'node': No such file or directory".
# These work (checked with Bun 1.3.14 and no node on PATH):
bunx ocpp-cp-simulator --help                        # bunx runs it under Bun by itself
bun install -g ocpp-cp-simulator && bun --bun "$(which ocpp-cp-sim)" --help

# Prebuilt release tarball (same package, from GitHub)
pnpm install -g https://github.com/shiv3/ocpp-cp-simulator/releases/download/cli-latest/ocpp-cp-simulator.tgz
bun install -g https://github.com/shiv3/ocpp-cp-simulator/releases/download/cli-latest/ocpp-cp-simulator.tgz

# From a local checkout
bun link              # in this repo
bun link ocpp-cp-simulator   # in any other project
```

The package installs four commands for the same entry point: `ocpp-cp-sim`, `ocpsim`, `cp-sim` and `ocpp-cp-simulator` (what `npx` / `bunx` run).

> Every install URL above is fetched by CI, so a URL printed here resolves. Do **not** use GitHub's `releases/latest/download/…` — releases made before the trains were unified carry no `.tgz`, so "latest" can land on one. Use the `cli-latest` URL below.
>
> `releases/download/cli-latest/ocpp-cp-simulator.tgz` is a rolling pre-release the `Release CLI` workflow moves onto every stable CLI release (a SemVer prerelease such as `v1.0.0-rc.1` is skipped), so the commands above always install the newest stable CLI. To pin a version, use that release's own asset instead, e.g. `releases/download/v0.10.0/ocpp-cp-simulator-0.10.0.tgz`. See [docs/entities/cli.md](docs/entities/cli.md#why-cli-latest-and-not-releaseslatest).
>
> The release tarballs are produced by the `Release CLI` workflow on `v*` tags (the same tag that builds the desktop app, so the CLI and the app share one version). A bare `bun install -g github:shiv3/ocpp-cp-simulator` does **not** work — `dist/` is built at release time, not committed, and bun doesn't install devDependencies for global packages so the on-install `vite build` can't run.

Then run from anywhere:

```bash
# Interactive REPL against a CSMS
ocpp-cp-sim --ws-url ws://localhost:9000/ocpp --cp-id CP001

# Headless daemon (Socket.IO control API only)
ocpp-cp-sim --daemon --http-port 9700

# Daemon + bundled browser UI on the same origin
#   open http://127.0.0.1:5172 to drive the daemon from the web console
ocpp-cp-sim --http-port 5172 --web-console \
            --cp-id CP001 --connectors 2 \
            --ws-url wss://csms.example.com/ocpp/

# Full kitchen-sink: persistent SQLite, JSON-line logs, demo scenario auto-loaded
ocpp-cp-sim --http-port 5172 --web-console \
            --cp-id CP001 --connectors 5 \
            --ws-url wss://csms.example.com/ocpp/ \
            --scenario-template-file docs/examples/scenarios/demo-charging.json \
            --scenario-connector all \
            --state-db ./state.db --log-format json
```

`--web-console` serves the browser UI (built into `dist/` and shipped inside the release tarball) from the same HTTP port as the Socket.IO control plane, so a single port is all you need to expose. See [CLI](docs/entities/cli.md) for the full flag reference and [Control plane](docs/concepts/control-plane.md) for the Socket.IO protocol.

> **Behind a reverse proxy?** Bound to a non-loopback host the daemon applies a safe same-origin CORS policy, so the web console served at a public URL will `403` its own assets until you name that origin with `--cors-origin https://your.url` (or, behind a trusted proxy, `--trust-forwarded-headers`). See [Access control → Behind a reverse proxy](docs/concepts/access-control.md#behind-a-reverse-proxy-traefik-nginx-caddy-) for details and an nginx + Authelia example compose.

## Documentation

`docs/` is organized as an [LLM Wiki](https://gist.github.com/karpathy/442a6bf555914893e9891c11519de94f): an interlinked knowledge base maintained by an LLM agent under the schema in [`CLAUDE.md`](CLAUDE.md).

- **Start here:** [Overview](docs/overview.md) · [Index of all pages](docs/index.md) · [Choosing an interface](docs/analyses/choosing-an-interface.md)
- **Entities** — [CLI](docs/entities/cli.md), [analyze](docs/entities/analyze.md), [Daemon](docs/entities/daemon.md), [Web console](docs/entities/web-console.md), [Desktop app](docs/entities/desktop-app.md), [Docker image](docs/entities/docker-image.md), [MCP endpoint](docs/entities/mcp-endpoint.md), [Scenario templates](docs/entities/scenario-templates.md), [CSMS peers](docs/entities/csms-peers.md), [Open EV Directory](docs/entities/open-ev-directory.md)
- **Concepts** — [Control plane](docs/concepts/control-plane.md), [Scenario format](docs/concepts/scenario-format.md), [Trace format](docs/concepts/trace-format.md), [State persistence](docs/concepts/state-persistence.md), [Log format](docs/concepts/log-format.md), [Network simulation](docs/concepts/network-simulation.md), [Access control](docs/concepts/access-control.md), [OCPP versions & transports](docs/concepts/ocpp-versions-and-transports.md), [Security profiles](docs/concepts/security-profiles.md), [Local vs Remote mode](docs/concepts/local-vs-remote-mode.md), [Vehicle profiles](docs/concepts/vehicle-profiles.md)
- **Analyses** — [Driving from an AI agent](docs/analyses/driving-from-an-ai-agent.md), [REST → Socket.IO migration](docs/analyses/rest-to-socketio-migration.md), [Testing strategy](docs/analyses/testing-strategy.md)
- **Sources** — summaries of the raw inputs (JSON schemas, example files, sibling READMEs, issues): [docs/sources/](docs/index.md#sources-sources)

Also browsable at https://deepwiki.com/shiv3/ocpp-cp-simulator.

## Highlights

- **AI agent & automation testing** — structured JSON logs, one Socket.IO `rpc`/`event` contract, an MCP endpoint, runtime-injected scenario templates with machine-readable verdicts, an unauthenticated health probe, and SQLite persistence. Minimal recipe and client options: [Driving from an AI agent](docs/analyses/driving-from-an-ai-agent.md).
- **SOAP versions (1.2, 1.5, 1.6S)** — full bidirectional OCPP-S in CLI / server mode, send-only in the browser: [OCPP versions & transports](docs/concepts/ocpp-versions-and-transports.md).
- **OCPP 1.6 security profiles 1–3** — Basic Auth with `AuthorizationKey`, server-certificate verification, mutual TLS: [Security profiles](docs/concepts/security-profiles.md).
- **Network simulation** — seeded latency / jitter, forced and periodic disconnects, delayed reconnect, configured at runtime: [Network simulation](docs/concepts/network-simulation.md).
- **Certification scenarios** — 47 `cert16-*` templates covering the OCPP 1.6 test cases, verified against SteVe: [Scenario templates](docs/entities/scenario-templates.md).
- **Diagnostics** — versioned OCPP trace files and DebugKit reports via `ocpp-cp-sim analyze`: [analyze](docs/entities/analyze.md).
- **Persistence** — the browser (sql.js + IndexedDB) and the daemon (`--state-db`) share one SQLite schema: [State persistence](docs/concepts/state-persistence.md).
- **Local vs Remote mode** — the browser decides once per load by probing `/v1/healthz`: [Local vs Remote mode](docs/concepts/local-vs-remote-mode.md).

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md): the checks to run before pushing, the wiki update rule, the contribution terms, and how issues and pull requests are labelled and assigned to milestones. Everyone taking part follows the [code of conduct](CODE_OF_CONDUCT.md).
