---
title: CLI (`ocpp-cp-sim`)
type: entity
summary: The headless binary (Node >= 22.13 or Bun) — interactive REPL, JSON Lines mode, daemon launcher, and Socket.IO client modes — plus the full flag reference.
sources:
  - apps/cli/src/main.ts
  - apps/cli/src/cli/
  - apps/cli/src/bundledDist.ts
  - apps/cli/src/exportK6/
  - packages/k6-host/
  - scripts/generate-k6-engine.ts
  - scripts/verify/k6/smoke.ts
  - "issue #1126"
  - apps/cli/src/types.ts
  - package.json (`bin`, `files`)
  - scripts/verify-cli-tarball.sh
  - scripts/verify-install-urls.sh
  - scripts/roll-cli-latest.sh
  - .github/workflows/cli-release.yml
  - .github/workflows/install-urls.yml
  - .github/workflows/ci.yml
  - "issue #320"
  - "issue #321"
  - apps/cli/src/vehicleCatalogConfig.ts
  - apps/cli/src/__tests__/tck-contract/
  - packages/core/src/utils/tckContract.templateIds.test.ts
  - packages/contracts/src/__tests__/tckContract.methods.test.ts
  - "issue #346"
  - "issue #886"
  - apps/cli/src/behavior/
  - apps/cli/src/traceCheck/
  - apps/cli/src/traceReplay/
  - apps/cli/src/traceToScenario/
  - apps/cli/src/suite/
  - packages/suite/
  - "issue #1165"
  - docker/entrypoint.sh
  - packages/contracts/eslint/behavior.js
  - examples/behaviors/
related:
  - suite-driver.md
  - ../concepts/error-reporting.md
  - daemon.md
  - analyze.md
  - docker-image.md
  - ../concepts/control-plane.md
  - ../concepts/scenario-format.md
  - ../concepts/trace-format.md
  - trace-replay.md
  - trace-to-scenario.md
  - open-ev-directory.md
  - ../concepts/charging-sessions.md
  - ../concepts/log-format.md
  - ../concepts/local-authorization.md
  - ../concepts/charger-engine.md
updated: 2026-12-28
---

# CLI (`ocpp-cp-sim`)

Headless charge point simulator for scripting, CI pipelines, and
AI/automation integration. Runs on [Node.js](https://nodejs.org/) >= 22.13 or on [Bun](https://bun.sh/). The same binary
is also the launcher for the [daemon](daemon.md) and a thin Socket.IO client
for a daemon someone else started.

## Prerequisites

- [Node.js](https://nodejs.org/) >= 22.13 **or** [Bun](https://bun.sh/) to run the package (#916); Bun to develop in the repository and to use behavior files (see [Runtimes](#runtimes))

## Quick Start

```bash
# Interactive REPL
ocpp-cp-sim --ws-url ws://localhost:9000/ocpp --cp-id CP001

# JSON Lines mode (for automation)
ocpp-cp-sim --ws-url ws://localhost:9000/ocpp --cp-id CP001 --json

# Daemon on the default TCP loopback port (http://127.0.0.1:9700)
ocpp-cp-sim --daemon

# npm script shorthand from a checkout
npm run cli -- --ws-url ws://localhost:9000/ocpp --cp-id CP001
```

### Installing as the `ocpp-cp-sim` command

The package exposes four bins for the same entry point: `ocpp-cp-sim`, its
aliases `ocpsim` and `cp-sim`, and `ocpp-cp-simulator` (the one `npx` / `bunx`
run, since it matches the package name). It can be invoked from anywhere once
installed:

```bash
# npm registry (recommended) — ships the web-console dist/. Runs on Node >= 22.13 or Bun.
npm install -g ocpp-cp-simulator      # or: pnpm install -g (needs Node >= 22.13 on PATH)
npx ocpp-cp-simulator --help          # no install
# Bun-only machine (no node on PATH), see "Bun-only machines" under Runtimes:
bunx ocpp-cp-simulator --help
bun install -g ocpp-cp-simulator && bun --bun "$(which ocpp-cp-sim)" --help

# The same package as a prebuilt release tarball
pnpm install -g https://github.com/shiv3/ocpp-cp-simulator/releases/download/cli-latest/ocpp-cp-simulator.tgz
bun install -g https://github.com/shiv3/ocpp-cp-simulator/releases/download/cli-latest/ocpp-cp-simulator.tgz

# From a local checkout (dev) — the bin is the built bundle, so build it first
# (the install needs a read:packages token, see CONTRIBUTING.md#setup)
GITHUB_TOKEN=${GITHUB_TOKEN:-$(gh auth token)} bun install
bun run build:cli
bun link
bun link ocpp-cp-simulator    # in any consumer project

# Then use ocpp-cp-sim anywhere
ocpp-cp-sim --ws-url ws://localhost:9000/ocpp --cp-id CP001
ocpp-cp-sim --daemon
```

> A plain `bun install -g github:shiv3/ocpp-cp-simulator` is **not**
> supported: the web-console `dist/` is built at release time (not committed to
> git), and bun does not install devDependencies for global packages so it
> cannot run `vite build` on install. Use the prebuilt tarball URL above.
> Release tarballs are produced by the `Release CLI` workflow on `v*` tags — the same tag that builds the desktop app, so the CLI, the app and the libraries share one version. (Releases up to `cli-v0.4.1` used a separate `cli-v*` train.)
>
> **npm registry.** `ocpp-cp-simulator` is published on npm (first version
> `0.10.0`, #814 / #815). The `publish-npm` job of the `Release CLI` workflow
> publishes the release's own tarball on every `v*` tag, authenticated by
> GitHub's OIDC token (npm trusted publishing, no stored secret; the trusted
> publisher allows `npm publish`) and gated on the repository variable
> `NPM_PUBLISH=true`. A SemVer prerelease (`v1.0.0-rc.1`) is published under
> the `next` dist-tag, never `latest`; a re-run of a tag already on npm skips.
> The bin is `dist-cli/main.js`, one bundle under a `node` shebang that also
> runs on Bun (#916). See [Runtimes](#runtimes).
>
> The first version had to be published by hand (a package that does not exist
> yet cannot have a trusted publisher); that publish also went through npm's
> staged-publish approval, which the trusted publisher's "Allow `npm publish`"
> setting skips for the CI publishes.

### Why `cli-latest` and not `releases/latest`

GitHub's own `releases/latest/download/…` is **not usable in this repository**
and must not be reintroduced (#321). The repo had two independent tag trains —
`v*` for the [desktop app](desktop-app.md) and `cli-v*` for the CLI (unified into `v*` after `cli-v0.4.1`) — and
`releases/latest` resolves across both. Whenever the newest release is a
desktop one, which is the case for roughly half of any release cycle, the URL
redirects to a release that carries no `.tgz` and the install command fails
with a 404. That is the steady state, not a transient.

The replacement is **`cli-latest`**, a rolling pre-release that
`scripts/roll-cli-latest.sh` moves onto every CLI release from
`cli-release.yml`, re-uploading the stable-named `ocpp-cp-simulator.tgz`:

```
https://github.com/shiv3/ocpp-cp-simulator/releases/download/cli-latest/ocpp-cp-simulator.tgz
```

It is scoped to the CLI train, so it stays correct without anyone remembering
to bump a version number, and it is kept a pre-release precisely so it can
never itself become the repository's "Latest" release, which the desktop train
owns. The per-tag `cli-vX.Y.Z` releases are published with `make_latest:
false` for the same reason, and release-drafter resolves the next desktop
version from `v*` tags only (`tag-prefix: "v"`), so a CLI release never
becomes the baseline of a desktop draft.

**Rollout status.** The pointer exists since `cli-v0.4.0` (2026-10-01), the
first CLI release cut after it was introduced, and this page and
[`README.md`](../../README.md) advertise it. A pinned version is still
installable from its own release asset
(`releases/download/cli-vX.Y.Z/ocpp-cp-simulator-X.Y.Z.tgz`); the quick-start
commands no longer go stale when a CLI release is cut.

**The contract.** `cli-latest` always serves the highest published
`cli-vX.Y.Z` release, and never a lower one, whatever order the pointer jobs
run in or fail in. Three carve-outs, stated rather than left to be discovered:

- A CLI release tagged with a SemVer prerelease or build-metadata suffix
  (`cli-v1.0.0-rc.1`) is not eligible to own the pointer and is ignored when
  picking the highest. Install those by their pinned URL.
- If the highest release is later _deleted_, the pointer follows the new
  highest downwards, with a `::warning::` — an unpublished release cannot be
  the thing the pointer serves. It never moves down on the strength of a
  release _listing_ alone; see
  [The marker is load-bearing, narrowly](#the-marker-is-load-bearing-narrowly).
- Replacing the asset is not atomic — GitHub has no atomic asset swap — so
  there is a window, bounded by two metadata calls rather than by a 2 MB
  upload, in which the URL can 404. It is recovered from rather than exited
  from; only a recovery that is exhausted — or that cannot establish what state
  the release is in — leaves it 404ing, and it says so loudly and says how to
  restore it.

**How it holds.** Every pointer run asks which is the highest published
`cli-v*` release and rolls to _that_, not to the version that triggered it. The
obvious alternative — each run moves the pointer to its own version, refusing
if a marker in the pointer's body names something newer — fails two ways, and
both shipped before this design:

- **Queue order is not version order.** GitHub keeps exactly one pending job
  per `concurrency:` group and replaces it with the most recently _queued_ one,
  and queue order here is release-job completion order. With 1.1 running, 1.3
  pending and a slow rerun of 1.2 arriving, 1.2's job evicts 1.3's, 1.2
  advances the pointer from 1.1, and the already-published 1.3 is never served.
- **An unverified marker is not a trustworthy authority.** Uploading the asset
  and writing the marker are two API calls. If the upload lands and the write
  does not, the URL immediately serves the new asset while the body still names
  the old version — and a later, older run passed its comparison against that
  stale marker and rolled the served bytes backwards. While the marker was
  trusted _unverified_, reversing the two calls only swapped which direction
  was wrong; it is the point lookup added later, described
  [below](#the-marker-is-load-bearing-narrowly), that makes one order safe. The
  code writes the marker first, and
  ["If this dies here…"](#if-this-dies-here-what-does-the-install-url-serve)
  says why.

Converging on the highest published release removes both, because it removes
the two things that were being trusted. Queue order stops mattering: whichever
job survives reaches the same state. A cancelled job costs nothing, because the
next one to run reaches that same state. A stale or hand-edited marker cannot
_by itself_ authorise anything — it is a **record** of what is served, and the
one decision it participates in is gated on a point lookup that verifies it
(see [the next section](#the-marker-is-load-bearing-narrowly)). It is
deliberately not used to short-circuit the upload, because that would put it
back on the trusted path.

#### The marker is load-bearing, narrowly

Converging on "the highest published release" is only as good as the listing it
is computed from, and `gh release list` is eventually consistent. Waiting until
the listing shows the _triggering_ tag closes "the listing has not caught up
with me". It does not close "the listing has not caught up with someone
**newer**": an older rerun can see a listing that looks complete, omits a
higher release, and would then overwrite the pointer downwards — recreating the
rollback this design exists to prevent.

In that one situation the marker is the only evidence the newer release exists,
so it _is_ consulted — as a lower bound on what has already been served, never
as authority to move. Whenever it names something higher than the listing did,
the run does a point lookup of that single release (a direct `GET` of one tag,
not a paginated list) and: **published** → the listing was stale, converge _up_
to it; **confirmed 404** → deleted, converge down with a warning; **draft** →
not published, converge down with a warning; **any other error** → fail closed
and leave the pointer alone. A hand-edited or corrupt marker therefore cannot
move the pointer anywhere — it can only trigger a lookup whose answer decides.

#### "If this dies here, what does the install URL serve?"

Asked of every mutating call, because the reviews of this script have found
partial-failure bugs rather than logic bugs:

| Step                          | URL then serves         | What the next run may conclude                                             |
| ----------------------------- | ----------------------- | -------------------------------------------------------------------------- |
| download the target's asset   | previous release        | nothing changed                                                            |
| write the notes (the marker)  | previous release        | marker over-claims: its lookup finds the release published, converges _up_ |
| upload `<asset>.incoming`     | previous release        | as above — the pending swap is completed by whichever run comes next       |
| delete the live asset         | **the only 404 window** | as above                                                                   |
| rename `.incoming` into place | new release             | consistent                                                                 |
| move the git tag              | new release             | consistent                                                                 |

The second column is the half this table used to cover. The third is where two
rounds of findings actually lived: a state is only safe if the **next** run
cannot draw a wrong conclusion from what it finds.

There is a third class of failure besides "it failed" and "it failed partway":
**"it may have succeeded and we cannot tell"**. A retry loop cannot distinguish
a lost request from a lost response, so an exhausted retry does not mean the
mutation was not applied. The rule is therefore that after an exhausted retry
of a mutation the state is **queried, never assumed**. Assuming a rename had
failed is what let the destructive `--clobber` fallback run against the asset
that same rename had already put in place — turning a cosmetic retry failure
into a dead install URL. Where each exhausted retry lands:

| Exhausted call            | What happens                                                                      |
| ------------------------- | --------------------------------------------------------------------------------- |
| write the notes (marker)  | Fail. Safe either way — if it did apply, the marker over-claims, which self-heals |
| upload `<asset>.incoming` | Fail. Safe either way — an orphan serves nothing and the next run clobbers it     |
| delete the live asset     | Query. Present → stop; absent → continue; unknown → stop                          |
| rename `.incoming`        | Query. Present → it worked; absent → fall back; unknown → **never** fall back     |
| fallback re-upload        | Query, so a lost response is not reported as a dead URL                           |
| create the pointer        | Query, same reason                                                                |
| move the git tag          | Query, to keep the warning honest. Cosmetic either way                            |

That is why the marker is written **first**, and why failing to write it is
fatal rather than a warning. Writing it last looked right in isolation — the
bytes are correct and the URL works, so why fail? — but it leaves a successful
swap whose marker still names the older version, and a later run on a stale
listing then sees nothing higher to verify and replaces the newer bytes with an
older tarball. Once the marker became a lower bound, the two directions of
staleness stopped being symmetric:

| Marker relative to the bytes | Consequence                                                              |
| ---------------------------- | ------------------------------------------------------------------------ |
| **over**-claims (ahead)      | Self-healing: the next run verifies the claim, converges up, finishes it |
| **under**-claims (behind)    | Permits a rollback — the failure this whole design exists to prevent     |

Writing it first also costs nothing when it fails: at that moment nothing else
has been touched, so the run can simply exit non-zero with the URL still
serving the previous release.

Lookups on that path preserve their status: "the asset is absent" and "the
asset could not be looked up" are different answers, and only the first may
allow the destructive fallback to proceed. Collapsing them is the fail-open
class this script closes everywhere else, and it caused the exact outcome the
fallback exists to prevent — a failed query read as absence lets `--clobber`
run against a live, working asset.

`gh release upload --clobber` is deliberately **not** used for the live asset.
Its own help says "If the upload fails, the original assets will be lost": it
deletes first and uploads second, so a transient failure would leave the URL
`README.md` advertises 404ing indefinitely. The new bytes go up under a
temporary name first, so the destructive step never runs until the replacement
is already on the server; then delete and rename, both fast metadata calls,
both retried, with a recovery that re-uploads under the live name — but only
once a query has _confirmed_ the live asset is absent. Only if that recovery is
also exhausted, or the state cannot be established, does the run exit with the
URL dead, and then it says so and says how to restore it.

The git tag is moved to the commit behind the _target_ release, not to the
checkout's `HEAD` — an older run that converged upward is checked out at its
own older tag, and tagging that would make the tag disagree with the asset. It
is moved through the refs API, so the checkout's fetch depth does not matter,
and failing to move it is a warning rather than an error: the tag is cosmetic
and the URL is already correct by then.

| Situation                                                            | What happens                                                                                                      |
| -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| A higher `cli-v*` release exists than the one that triggered the run | `::notice::`, pointer goes to the higher one                                                                      |
| Release listing cannot be read                                       | **Release fails.** The highest release is unknown, so the pointer is left alone                                   |
| Listing is stale and omits the triggering release                    | Retried; then the triggering version is used as a floor, since its publish job demonstrably finished              |
| Listing is stale and omits a release the marker records as higher    | Point lookup decides: published -> converge up; 404 or draft -> converge down, warned; other error -> fail closed |
| Target release has no (or an empty) `ocpp-cp-simulator.tgz`          | **Release fails** rather than pointing at a release that cannot be served                                         |
| Pointer lookup returns a confirmed **404**                           | Pointer is created                                                                                                |
| Pointer lookup fails any **other** way (401, 403, 5xx, DNS)          | **Release fails.** "Absent" must never be inferred from a transient error                                         |
| Pointer's marker is missing or unparseable                           | `::warning::`, marker overwritten — in this state it carries no information                                       |
| Pointer's marker names a version **higher** than the target          | Point lookup of that release decides (row above); it is never simply overwritten                                  |
| A mutation exhausts its retries                                      | The state is **queried**, never assumed — a lost response is not a failed request                                 |
| Version given is a prerelease or has build metadata                  | **Release fails** with an error naming the reason                                                                 |

Versions are compared numerically field by field, never with `sort -V`, which
is not SemVer-aware: it orders `1.0.0-rc.1` _after_ `1.0.0`. The asset is taken
from the target release itself, so the bytes the pointer serves are provably
the bytes that release published. The **marker is written first**, then the
asset is swapped, then the tag moves — that order is the safety invariant, not
an implementation detail, and the reasoning is in
["If this dies here…"](#if-this-dies-here-what-does-the-install-url-serve).
Do not reverse it.

**Only the pointer move is serialised.** `cli-release.yml` is two jobs: the
publish job, which creates the per-tag `cli-v*` release, and `roll-pointer`.
The `concurrency:` group is on `roll-pointer` alone. It must not be on the
workflow or on the publish job: GitHub cancels the _pending_ run when a newer
one enters a group, and `cancel-in-progress: false` protects only the run
already executing — so a workflow-level group would cancel a queued CLI release
outright and it would never publish its own `cli-v*` assets, which are the
release. The group on `roll-pointer` exists only to stop two `--clobber`
uploads interleaving; it is not what makes the pointer correct, and it must not
be, because it is that group's own eviction behaviour that the convergence
above is written to survive. `verify-install-urls.sh` asserts this placement so
the group cannot migrate back up.

CI runs `scripts/verify-install-urls.sh` on every pull request, and what it
does there depends on the diff (#808). It **fetches** every install command
this page and `README.md` advertise and fails if one does not return 200 — an
earlier version of the guard only checked that the places restating the command
agreed with each other, which is no guard at all, since several places agreeing
on a broken URL is precisely the state #321 describes. It also refuses any
`releases/latest/download` install command, and asserts that `cli-release.yml`
still advertises the rolling URL and still moves it through the roll script.
Prose that merely names a URL (such as the block above) is exempt: it is not an
instruction a reader will paste.

The fetch needs a reachable GitHub release, so it is not run for every pull
request. A pull request gets the full script only when its diff adds or removes
a line matching `(pnpm|bun|npm) install -g https://` in a Markdown file (the
pattern the script itself greps for) or touches `cli-release.yml`,
`roll-cli-latest.sh` or the script; any other pull request runs
`scripts/verify-install-urls.sh --offline`, which keeps every repository-only
invariant and skips the fetch. A push to `main` always fetches, and the
`Install URLs` workflow (`.github/workflows/install-urls.yml`) fetches daily,
so a broken `cli-latest` is still noticed between such changes.

### What the package ships

`package.json`'s `files` field lists two build outputs and no sources:

| Entry      | What it is                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `dist-cli` | `main.js`, the `bin`: one ES-module bundle of `apps/cli/src/main.ts` with a `#!/usr/bin/env node` shebang that runs on Node and on Bun (`bun run build:cli`, `scripts/build-cli.ts`, built with rolldown; `bun build --target=node` emits some modules twice, #916). The Docker image and the Tauri sidecar keep the `bun build --target=bun` output (`bun run build:cli:bun`). Every repository module the CLI imports is inlined — the [OCA JSON schemas of the SDK](../sources/sdk-ocpp-schemas.md) the MCP endpoint serves, `packages/core/schema/scenario.schema.json` and the scenario templates included |
| `dist`     | The Vite-built web console served by `--web-console`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |

Both are built by `prepack` (and explicitly by `cli-release.yml`), never
committed. The bundle finds `dist/` one level up from itself
(`resolveBundledDist` in `apps/cli/src/bundledDist.ts`), and `export-k6` writes its k6 engine
from an embedded copy (`apps/cli/src/exportK6/engine.generated.ts`, the
`packages/k6-host` bundle, written by `bun run gen:k6-engine`; not committed,
`build:cli`, `build:cli:bun`, the sidecar build and the CI compile smoke run it
first, and a checkout builds the engine on the fly). Nothing in the package depends on the source
layout, which is what let the sources move into `packages/` and `apps/`
(#578) without the published CLI noticing. The same holds for the
[Open OCPP Trace SDK](../concepts/trace-format.md#reference-implementation)
(#886): `@open-ocpp-trace/*` are root `devDependencies`, inlined into
`dist-cli/main.js` and `dist/`, so the published manifest does not depend on
them and installing the package needs no GitHub Packages token.

Until 2026-11-04 the tarball shipped the sources instead, and `files` listed
every `src/` directory the CLI imported. Between 2026-07-01 and 2026-09-12
that list omitted `src/data`, `src/ocpp`, `src/trace` and `vendor`, so the
tarball the release workflow produced could not start at all (#320). Nothing
caught it because the only checks on the tarball were `tar -tf | grep`s for
three filenames that happened to be present — a listing check cannot see a
path nobody thought to name. `scripts/verify-cli-tarball.sh` replaced them
and still guards the bundle: it installs the tarball into a throwaway global
prefix (refusing one that ships `src/`, `packages/` or `apps/`, or a `workspace:` dependency in its manifest; then installing it with npm as well) and then boots it — `--help`, a
`bun build --compile` over the installed bundle (every bare specifier it kept
must resolve from the installed package), the daemon answering
`GET /v1/healthz` with a charge point bootstrapped, `export-k6` writing its
engine, and, when `dist/` is present, the web console serving its shell. It
runs on every pull request (`ci.yml`) as well as at release time, so
packaging breaks on the PR that breaks it. `apps/cli/src/build/__tests__/cliBundle.bun.test.ts`
pins the same shape without `npm pack`: it builds the bundle into a directory
outside the checkout and runs it from another one.

`--runtime node|bun` (#916) pins the runtime: `node` cuts PATH down to node's
directory (the script fails if `bun` is still found), installs with npm only
and runs the bin through its `node` shebang; `bun` is a Bun-only machine: PATH
holds the system tools minus node / npm / npx plus bun (the script fails if
`node` is still found), the tarball is installed with `bun install -g` and the
bin runs as `bun --bun <bin>`. It also prints what running the bin directly
does there (it fails, see below).
A `--json` status command over stdin is part of the smoke. The `cli-runtimes`
job in `ci.yml` runs it on Node 22.13 (the floor), 24 and 26 (current LTS) and
on Bun, with `--expect-dist`. The vitest suite stays on Node `lts/*` only: six
test files use the global `CloseEvent`, which Node 22 lacks.

The [Docker image](docker-image.md) does not run the published bundle: it
builds `dist-cli/main.js` with `bun run build:cli:bun` (`bun build --target=bun`,
a `bun` shebang) and runs that under Bun, and
`cliBundle.bun.test.ts` pins that bundle. The desktop [sidecar](desktop-app.md)
is `bun build --compile` of `apps/cli/src/main.ts`; the embedded k6 engine
serves both.

All flags described below apply whether you run the installed `ocpp-cp-sim`
command or, from a source checkout, `bun apps/cli/src/main.ts …`.

## Runtimes

The published package runs on **Node >= 22.13** (tested on 22.13, 24 and 26,
the current LTS) **and on Bun**; the same `dist-cli/main.js` serves both
(#916). `engines.node` is `>=22.13.0`. The runtime is chosen once at start-up
(`typeof Bun`, `apps/cli/src/runtime/`).

| Area                                                  | Node                                                                            | Bun                                   |
| ----------------------------------------------------- | ------------------------------------------------------------------------------- | ------------------------------------- |
| HTTP / Socket.IO (daemon, web console, SOAP listener) | `node:http` + the stock Socket.IO engine                                        | `Bun.serve` + `@socket.io/bun-engine` |
| State DB (`--state-db`)                               | `node:sqlite` (its ExperimentalWarning is filtered)                             | `bun:sqlite`                          |
| OCPP WebSocket client                                 | `ws` (handshake headers, TLS options, `--ws-max-payload`, `--ws-local-address`) | native `WebSocket` (`--ws-proxy`)     |
| `behavior build`, `--behavior`, `--watch-behaviors`   | **not available**: fails with "needs Bun"                                       | available                             |
| Sentry (`SENTRY_DSN`)                                 | `@sentry/bun` without the Bun-only integrations, `runtime: node`                | `@sentry/bun`                         |

Where a flag differs per runtime, the flag table says so (`--ws-proxy` is Bun
only, `--ws-max-payload` and `--ws-local-address` are Node only: a start that
asks for the other runtime's option is refused, not silently ignored). To use a
behavior file from an npm install, run the CLI under Bun:
`bunx --bun ocpp-cp-simulator --behavior ./b.ts ...`.

### Bun-only machines

The bin starts with `#!/usr/bin/env node`. Where Node is not installed, a plain
`ocpp-cp-sim` (the symlink `bun install -g` creates) therefore **fails** with
`/usr/bin/env: 'node': No such file or directory`. This is a known regression
of #916: before it the shebang was `bun` and `bun install -g` plus a plain run
worked on a Bun-only machine. What works there, verified with Bun 1.3.14 and no
`node` on PATH (CI job "CLI on Bun (no Node)" covers the `bun --bun` row; the `bunx` row was checked by hand):

| Command                                                                         | Result                                                           |
| ------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| `bun install -g ocpp-cp-simulator`, then `ocpp-cp-sim ...`                      | fails: `env: 'node': No such file or directory`                  |
| `bun install -g ocpp-cp-simulator`, then `bun --bun "$(which ocpp-cp-sim)" ...` | works (also `bun "$(which ocpp-cp-sim)" ...`)                    |
| `bunx ocpp-cp-simulator ...` / `bunx --bun ocpp-cp-simulator ...`               | works: with no Node on PATH `bunx` runs the bin under Bun itself |

Workaround: use `bunx` / `bun --bun <bin>`, or a shell alias
`alias ocpp-cp-sim='bun --bun "$(which ocpp-cp-sim)"'`, or install Node.

Not changed: the [Docker image](docker-image.md) and the Tauri sidecar run on
Bun with a separate `bun build --target=bun` bundle (`bun run build:cli:bun`).
Building the package from the repository still needs Bun (`bun run build:cli`);
only running it does not. CI proves the Bun-free run: the `cli-runtimes` job
(see [What the package ships](#what-the-package-ships)).

## Operation Modes

### 1. Interactive REPL

Default mode. Connects to a CSMS and provides a `ocpp>` prompt.

```bash
ocpp-cp-sim --ws-url ws://localhost:9000/ocpp --cp-id CP001
```

```
OCPP CP Simulator CLI - CP001 (1 connector(s))
Target: ws://localhost:9000/ocpp
Type "help" for available commands.

ocpp> connect
Connecting...
[EVENT] connected to CSMS
Connected.
ocpp> start 1 TAG001
Transaction start requested on connector 1
ocpp> status
ChargePoint: CP001  Status: ...
  Connector 1: Charging (Operative)  Meter: 0 Wh  TX#12345
```

#### REPL Commands

| Command                                 | Description                              |
| --------------------------------------- | ---------------------------------------- |
| `connect`                               | Connect to CSMS (sends BootNotification) |
| `disconnect`                            | Disconnect from CSMS                     |
| `status`                                | Show charge point and connector status   |
| `start <connector> <tagId>`             | Start a transaction                      |
| `stop <connector>`                      | Stop a transaction                       |
| `meter <connector> <value>`             | Set meter value (Wh)                     |
| `send-meter <connector>`                | Send current meter value to CSMS         |
| `heartbeat`                             | Send a single heartbeat                  |
| `heartbeat start <seconds>`             | Start periodic heartbeat                 |
| `heartbeat stop`                        | Stop periodic heartbeat                  |
| `authorize <tagId>`                     | Send authorization request               |
| `connector-status <connector> <status>` | Update connector status                  |
| `help`                                  | Show help                                |
| `exit` (or `quit`)                      | Exit                                     |

### 2. JSON Lines Mode

Machine-readable mode for automation and AI agent integration. Each line of
stdin is a JSON command; each line of stdout is a JSON response or event.
By default the simulator's own log lines (`[ts] [INFO] ...`, including every
`Sent:` / `Received:` wire line, see the TCK contract below) share stdout with
the JSON lines. Add `--log-to-stderr` to send them to stderr so stdout is pure
JSON Lines (#1088); `--log-file <path>` keeps a copy in a file and
`--log-level` thins them out.

```bash
ocpp-cp-sim --ws-url ws://localhost:9000/ocpp --cp-id CP001 --json
```

In the [Docker image](docker-image.md#running-the-cli) the same arguments work
without `--entrypoint`: `docker run -i <image> --json --cp-id CP001 --ws-url …`.

#### Request Format

```json
{"id": "req-1", "command": "connect"}
{"id": "req-2", "command": "start_transaction", "params": {"connector": 1, "tagId": "TAG001"}}
{"id": "req-3", "command": "status"}
```

#### Response Format

```json
{"id": "req-1", "ok": true}
{"id": "req-2", "ok": true}
{"id": "req-3", "ok": true, "data": {"id": "CP001", "status": "Available", "error": "", "connectors": [...]}}
```

Error responses:

```json
{ "id": "req-x", "ok": false, "error": "error description" }
```

#### Event Format

Asynchronous events are emitted as JSON lines without an `ok` field:

```json
{"event": "connected", "data": {}, "timestamp": "2025-01-01T00:00:00.000Z"}
{"event": "connector_status", "data": {"connectorId": 1, "status": "Charging", "previousStatus": "Available"}, "timestamp": "..."}
```

#### Available JSON Commands

The JSON-mode `command` IDs are **exactly** the CP-scoped Socket.IO RPC method
names of the daemon — `connect`, `status`, `start_transaction`,
`run_scenario`, … — and take the same `params`. The single canonical table
(params, constraints, notes) lives in
[Control plane → CP command methods](../concepts/control-plane.md#cp-command-methods);
the daemon and `--json` mode each dispatch them with their own handler.

#### TCK contract

[open-ocpp-tck](https://github.com/juherr/open-ocpp-tck) (the OCPP conformance
runner, [#271](https://github.com/shiv3/ocpp-cp-simulator/issues/271)) runs
this CLI as a charge point: `--json --ws-url … --cp-id … --ocpp-version …`
with stdin kept open. The parts it depends on are a stable contract
([#346](https://github.com/shiv3/ocpp-cp-simulator/issues/346)); the golden
tests named below fail on an incompatible change:

| Surface                 | What is promised                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Pinned by                                                                 |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| JSON Lines commands     | `connect`, `status`, `start_transaction`, `stop_transaction`, `authorize`, `heartbeat`, `send_meter_value`, `transaction_event`, `load_scenario_template`, `get_scenario`, `remove_scenario`, `load_scenario`, `run_scenario`, `run_scenario_template` keep their name and the parameters of the [CP command table](../concepts/control-plane.md#cp-command-methods). The test sends the optional parameters with non-default values (`context: "Sample.Clock"`, `reason: "EVDisconnected"`, 2.0.1 `CablePluggedIn` / `EVConnected` / `EVDeparted`, `once: true`) and reads them back off the wire, because JSON mode ignores keys it does not know | `apps/cli/src/__tests__/tck-contract/tck.jsonLines.golden.bun.test.ts`    |
| Template-once flow      | On one connector, before `connect`: `load_scenario_template`, `get_scenario`, `remove_scenario`, then `load_scenario` of the same definition with `enabled: false`. The scenario id is kept (`<templateId>-c<connector>`), the disabled copy does not auto-start when the station boots, and `run_scenario` with the original id starts it                                                                                                                                                                                                                                                                                                          | same                                                                      |
| Parameter shapes        | The keys of each command above and whether each is optional. Required keys and existing keys never change; a new key must be optional (`idTokenType` of `authorize` / `start_transaction` is one, #599 / #672; so is `maxDurationSeconds` of `run_scenario_template`, #1101). A rename goes through an alias period (rules below)                                                                                                                                                                                                                                                                                                                   | `packages/contracts/src/__tests__/tckContract.methods.test.ts`            |
| Response envelope       | `{id, ok: true, data?}` / `{id, ok: false, error}`; `data` is absent, not `null`, for commands without a result; `load_scenario_template` answers `{scenarioId}` (`<templateId>-c<connector>`), `remove_scenario` answers `{removed}`                                                                                                                                                                                                                                                                                                                                                                                                               | same                                                                      |
| Events                  | `{event, data, timestamp}` on the same stream, e.g. `boot_notification`, `scenario_started`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | same                                                                      |
| Exit                    | EOF on stdin ends the process with exit code 0 once every command already read has written its response line                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | same                                                                      |
| Wire log lines          | In the default `--log-format plain`, every frame is one stdout line `[<ISO-8601 UTC ms>] [INFO] [WebSocket] Sent: <raw frame>` or `… Received: <raw frame>`; on a [simulated clock](../concepts/log-format.md#lines-on-a-simulated-clock) the time reads `[<ISO-8601 UTC ms> sim]`; the frame text is what went over the socket, except that secrets are redacted (below)                                                                                                                                                                                                                                                                           | `apps/cli/src/__tests__/tck-contract/tck.wireLogLines.golden.bun.test.ts` |
| `cert16-*` template ids | Every id that was shipped keeps resolving through `load_scenario_template` / `run_scenario_template`. The set only grows                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | `packages/core/src/utils/tckContract.templateIds.test.ts`                 |

`start_transaction` answers once the transaction exists or the start was
refused ([#813](https://github.com/shiv3/ocpp-cp-simulator/issues/813)), on 1.6
and 2.x: after the Authorize answer when the station asks one. A client can send
the next command (`transaction_event`, `stop_transaction`) as soon as the reply
arrives, without waiting for a `Started` event. The reply carries
`data: {started, denialStatus?, refusal?}`; `started: false` is still
`ok: true`, `denialStatus` is the non-Accepted Authorize status when that was the
reason, and `refusal` is what the connector had against it
([values](../concepts/charging-sessions.md#a-start-that-waits-for-its-authorization)).
`data` is an optional addition to the envelope.

The frames and the `suite run --json` report also have JSON Schemas, and the
whole policy (what is stable, the alias period, the pins) is on
[Contract stability](../concepts/contract-stability.md).

Rules when changing these:

- New parameters are optional. A command or parameter is not renamed or
  removed without an alias that keeps the old name working for at least one
  minor release.
- A `cert16-*` template is not removed or renamed in one step: register the
  old id as an alias entry for a release first. The TCK pins the image by
  digest, so the alias period is what gives it time to re-pin. Whether the JSON
  templates stay owned here is open (the Gherkin scenarios may become the
  source and the templates generated); the ids stay stable either way.
- The golden tests are not updated to make them pass. A deliberate break is a
  wire or default change: announce it in the release notes and tell the TCK
  repository.
- Frames on stdout pass the [log redactor](../concepts/log-format.md): a secret
  in a payload (`AuthorizationKey`, `BasicAuthPassword`, `password`, private
  keys) reads `[redacted]`, so a TCK assertion cannot depend on its value.

The TCK reads the rest of the surface only through these: the trace file
(`--trace-output`, [Trace format](../concepts/trace-format.md)) and the flags
`--ws-url`, `--cp-id`, `--ocpp-version`, `--basic-auth-user` /
`--basic-auth-pass` and the security flags; `--connectors` reaches it only
through the TCK's `SIM_EXTRA_ARGS`.

### 3. Daemon / Server Mode

Long-running process that exposes health, optional static web-console assets,
and a Socket.IO control plane on TCP. See [Daemon](daemon.md) for the process
itself and [Control plane](../concepts/control-plane.md) for the full RPC
reference.

```bash
# Start daemon on the default TCP target: http://127.0.0.1:9700
ocpp-cp-sim --daemon &

# Start daemon with an initial CP and default TCP control plane
ocpp-cp-sim --ws-url ws://localhost:9000/ocpp --cp-id CP001 --daemon &

# Start foreground server on a custom TCP port
ocpp-cp-sim --http-port 9701

# Daemon + bundled browser UI
ocpp-cp-sim --daemon --web-console
```

#### Server Files

| File                   | Description                                                                                                                                                                                                                                                                                                                            |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/tmp/ocpp-server.pid` | PID file for duplicate detection (daemon). Start refuses while the recorded PID is alive (including a process of another user); a file holding the daemon's own PID (a restarted container) counts as stale. The file is written to a temporary name and renamed into place, so a symlink at the path is replaced, not written through |

There is no Unix-domain socket listener. `--unix-socket <path|none>` is still
accepted for launcher compatibility, prints a deprecation warning, and is
ignored (see [REST → Socket.IO migration](../analyses/rest-to-socketio-migration.md)).

**Network Simulation** — configuration is applied at runtime via the daemon's
Socket.IO RPC methods or MCP tools; there are no `--network-sim-*` startup
flags. See [Network simulation](../concepts/network-simulation.md).

#### Multiple Charge Points in One Process

`--cp-id` becomes optional in server mode. A whole fleet can be bootstrapped
from the flags:

```bash
# CP001 .. CP020, all pointed at the same CSMS
ocpp-cp-sim --http-port 5172 --cp-id CP --cp-count 20 \
            --ws-url wss://csms.example.com/ocpp/
```

`--cp-id-pattern` overrides the generated ids (`--cp-id-pattern "site-a-{n:04}"`).
A startup scenario, if given, is loaded onto every charge point in the fleet,
and so are the labels of a repeated `--label key=value` (`--label site=lab
--label env=ci`), so the fleet comes up already selectable with
`cp.list { labels }` (#472).

The whole fleet is registered before anything dials the CSMS, so `cp.list`
answers immediately even against an unreachable one; connecting then proceeds
8 charge points at a time. For SOAP, `--soap-public-base-url` (or the origin a
`--soap-tunnel` yields) is re-derived per generated id, while an explicit
`--soap-callback-url` must carry the same `{n}` placeholder — one callback
address cannot route a fleet.

Additional CPs can also be added at runtime with the browser UI, the
`cp.create` Socket.IO RPC method, or `cp.create_many` for a batch:

```js
await rpc({
  method: "cp.create",
  params: {
    cpId: "CP001",
    wsUrl: "ws://localhost:9000/ocpp",
    connectors: 1,
    autoConnect: true,
  },
});
```

#### Startup Scenarios

Run a scenario automatically when bootstrapping a CP at startup. All three
sources can target a single connector, a comma-separated list, or every
connector via `--scenario-connector all`.

```bash
# Built-in template on connector 1
ocpp-cp-sim --daemon --ws-url ws://localhost:9000/ocpp --cp-id CP001 \
  --scenario-template full-charging-cycle --scenario-connector 1

# Concrete scenario JSON file (cpId/connectorId baked in)
ocpp-cp-sim --daemon --ws-url ws://localhost:9000/ocpp --cp-id CP001 \
  --scenario /path/to/scenario.json --scenario-connector 1

# cpId-independent template JSON applied to every connector
ocpp-cp-sim --daemon --ws-url ws://localhost:9000/ocpp --cp-id CP001 --connectors 5 \
  --scenario-template-file /path/to/template.json \
  --scenario-connector all

# Or pick specific connectors
ocpp-cp-sim --daemon ... --scenario-template-file /path/to/template.json \
  --scenario-connector 1,3,5
```

`--scenario-template-file` reads a JSON file shaped like a
`ScenarioDefinition` (the format the browser Scenario Editor exports — see
[Scenario format](../concepts/scenario-format.md) for the field reference and
the published [JSON Schema](../../packages/core/schema/scenario.schema.json)), then clones it
per connector — rewriting `targetType`, `targetId`, `id`, and `name` — so each
connector runs an independent state machine from the same file. `--scenario`
and `--scenario-template` fan out the same way when `--scenario-connector`
resolves to more than one id. Both `--scenario` and `--scenario-template-file`
validate the file against that schema at load time and warn (never reject)
on a mismatch. Built-in template ids are listed in
[Scenario templates](scenario-templates.md).

**At most one of the three.** `--scenario`, `--scenario-template` and
`--scenario-template-file` each load a definition onto every selected
connector, so passing two is refused at parse time with a message naming the
flags it cannot reconcile — the daemon does not start. They were silently
ranked before, and the three places in the daemon that derive from these flags
ranked them differently: see the startup rules in
[Daemon](daemon.md#file-hot-reload).

**Restarts with `--state-db`.** Each instance a startup flag loads keeps the
same id across restarts, and one the flag creates records which flag
generated it. A restart removes the startup instances the current flags no
longer call for — a connector dropped from `--scenario-connector`, a file
whose own `id` changed, a switched or dropped flag — and an older build's
clock-suffixed instance of what it installs on the same connector, but never
another scenario (#338). Details: [Daemon](daemon.md#file-hot-reload).

### 4. Client Modes (`--send` / `--events` / `--stop`)

The same binary doubles as a TCP Socket.IO client for a running daemon. Client
modes default to `http://127.0.0.1:9700`, so `--http-url` is optional for a
bare local daemon.

```bash
# Send command to a running local daemon (default target is 127.0.0.1:9700)
ocpp-cp-sim --cp-id CP001 --send '{"command":"status"}'

# Send command via an explicit TCP URL
ocpp-cp-sim --cp-id CP001 --http-url http://127.0.0.1:9701 \
  --send '{"command":"status"}'

# Subscribe to real-time events for one CP
ocpp-cp-sim --cp-id CP001 --events

# Subscribe to all CP and registry events
ocpp-cp-sim --events --all

# Talk to a daemon protected by --web-console-basic-auth-*
ocpp-cp-sim --cp-id CP001 --http-url http://127.0.0.1:9700 \
  --send '{"command":"status"}' \
  --http-basic-auth-user admin --http-basic-auth-pass secret

# Stop CP001's running transactions (reason Other), wait for the answers, then disconnect
ocpp-cp-sim --cp-id CP001 \
  --send '{"command":"disconnect","params":{"stopTransactions":true}}'

# Shut down the server
ocpp-cp-sim --stop
```

`--send` exits 0 when the daemon answers `ok: true` and 1 otherwise: invalid
JSON, a value that is not a command object (`{"command": "..."}`, printed as
`{"id":null,"ok":false,"error":"Invalid JsonCommand"}`), a refused command, or
an unreachable daemon.

`--send` is for CP-scoped JSON commands and requires `--cp-id`. Daemon-level
methods such as `cp.create`, `logs.get`, and `state.reset` are available over
the Socket.IO RPC contract documented in
[Control plane → Daemon methods](../concepts/control-plane.md#daemon-methods)
and through the browser UI. `stopTransactions` on `disconnect` and `cp.delete` is a daemon feature
([Control plane → Stopping transactions on close](../concepts/control-plane.md#stopping-transactions-on-close)):
the standalone JSON Lines and REPL `disconnect` ignore it. How the client authenticates to a protected
daemon is covered in [Access control](../concepts/access-control.md#authenticating-to-a-protected-daemon).

### Time scale

`--time-scale <N>` (every mode, daemon included) makes the charge points of the process read a clock that runs N times
faster than the wall clock (a `ScaledClock`: timers fire after `ms / N` real milliseconds, `now()` advances N times faster
from the wall-clock time the process started at). A scenario with a 5-minute Auto MeterValue node finishes in 5 / N
minutes against a **real** CSMS, which the in-process `VirtualClock` of the tests cannot do (it only moves when told to
and keeps real I/O out).

```bash
ocpp-cp-sim --ws-url ws://localhost:9000/ocpp --cp-id CP001 --json --time-scale 20
ocpp-cp-sim --daemon --time-scale 240 --time-origin 2031-02-03T04:05:06Z
```

Limits, all consequences of only the charge point's clock being accelerated:

- **Wire timestamps run ahead of the wall clock** (`StartTransaction.timestamp`, `MeterValues` sampled times, a
  reservation's expiry the charge point computes): after 60 s of real time at N = 20 they are 20 minutes ahead. A CSMS that
  validates timestamps against its own clock may reject or flag them.
- **The CSMS sees N times the traffic**: Heartbeats, MeterValues and retries come N times as often, and the energy a
  meter node adds per interval is unchanged, so a transaction accrues N times the energy per real second. A CSMS that
  rate-limits or disconnects a chatty station will react.
- **CSMS-side timeouts do not accelerate**, the charge point's do: its own wait for an answer (the call timeout of the
  serial CALL queue, retry intervals) shrinks to `ms / N` real milliseconds, so a CSMS that answers
  slowly looks unresponsive at a high N. Keep N small (20 or less) against a real CSMS; a local mock tolerates more.
- **Peers and the transport stay on the wall clock where they talk to a real peer**: the handshake timeout, the
  WebSocket ping, TLS and network-simulation delays do not shrink. The WebSocket reconnect back-off, a fault rule's
  `reconnectDelayMs` and the station's own CALL timeout and retry timers do follow the station clock.
- Scenario `forSeconds` loops, `delay` nodes, wait timeouts and `maxDurationSeconds` count station time, so they speed up
  with it. The run history's `startedAt` / `endedAt` and `durationMs` are wall-clock. `scenario_status`'s `currentNodeStartedAt`
  is station time, so the console's elapsed and remaining time of a wait is off at N other than 1.
- Every charge point of the process reads the **same** clock. `--time-origin <ISO>` starts it at a given instant (alone it
  runs at scale 1), and the control plane reads and moves it afterwards: `clock.get`, `clock.set { scale?, now? }`
  (and, with `--time-mode stepped`, a clock that moves only on `clock.advance`; see below)
  ([Control plane](../concepts/control-plane.md#daemon-methods)). The full list of what follows the clock and what does not
  is [Simulated and accelerated time](../concepts/simulated-time.md).

## Subcommands

### analyze

`ocpp-cp-sim analyze <trace.jsonl>` runs OCPP DebugKit's failure-pattern
detection over a [trace file](../concepts/trace-format.md) or a running
daemon's stored logs and writes a Markdown / HTML report. It has its own page:
[analyze](analyze.md).

### trace check

`ocpp-cp-sim trace check <trace.jsonl>` checks a recorded session for
physical and protocol invariants — energy register monotonic, energy vs
integrated power, SoC vs energy and capacity, power within the limits and
charging profiles in force, phase currents vs power and voltage, meter
timestamps and sample interval, transaction message order, StatusNotification
transitions — and exits 1 on a violation (`--json` for one JSON object). It
has its own page: [trace check](trace-check.md).

### trace replay

`ocpp-cp-sim trace replay <trace.jsonl> --csms <ws-url>` plays the station side
of a recorded session against a CSMS (the recorded CALLs in order with the
recorded gaps, the recorded replies to the CSMS's CALLs) and prints whether the
CSMS did what it did when recorded: exit 0 reproduced, 1 diverged, 2 bad input
or connection error. It does not run the station engine. It has its own page:
[trace replay](trace-replay.md).

### trace to-scenario

`ocpp-cp-sim trace to-scenario <trace.jsonl>` writes one connector's recorded
session as a [scenario](../concepts/scenario-format.md) that drives the real
station engine through the same visible steps (plug, token, start, the recorded
energy register of each meter value, stop reason, unplug), and lists on stderr
and in the scenario's `description` what a scenario cannot express. It has its
own page: [trace to-scenario](trace-to-scenario.md).

### cp probe

`ocpp-cp-sim cp probe` checks whether a charge point with the given settings
would get into the CSMS, before anything is created (#1132). It takes the
connection flags of a local charge point — `--cp-id`, `--ws-url`,
`--ocpp-version`, `--basic-auth-user` / `--basic-auth-pass`,
`--security-profile`, `--authorization-key`, `--tls-ca` / `--tls-cert` /
`--tls-key`, `--header`, `--ws-subprotocol` and the `--ws-*` handshake flags —
opens one WebSocket handshake exactly as that charge point would, and closes
it. No OCPP message is sent and nothing is created.

```shell
ocpp-cp-sim cp probe --cp-id CP001 --ws-url wss://csms.example.com/ocpp \
  --security-profile 2 --authorization-key 0011…ff --json
# {"ok":false,"code":"credentials_refused","stage":"upgrade","httpStatus":401,
#  "url":"wss://csms.example.com/ocpp/CP001","message":"…","hint":"…",…}
```

- Without `--json` it prints `ok: <url> (subprotocol …)`, or `failed: <code> at
<stage>` with the URL, message and hint, then any warnings (e.g. a URL that
  already ends with the charge point id).
- Exit status: **0** when the verdict is `ok`, **1** otherwise, including a
  probe that could not run (bad flags, an unreachable daemon).
- The budget is `--ws-handshake-timeout-ms` (default 8000).
- `--http-url <url>` (with `--http-basic-auth-*`) runs the check on that daemon
  instead, from its network, through the `cp.probe` RPC; TLS files are then
  read on the daemon's host.
- The SOAP versions have no WebSocket and are refused.

The verdict fields and every `code` / `stage` are listed under
[cp.probe](../concepts/control-plane.md#cpprobe--connection-check-before-creating-1132).

### cp snapshot

`ocpp-cp-sim cp snapshot export|import` moves one charge point's state as one
versioned JSON file (#1085) through a running daemon, with or without
`--state-db` (without it nothing survives the end of the daemon). What is
and is not in the file, the redaction and versioning rules and the import
checks are in [State persistence → Snapshots](../concepts/state-persistence.md#snapshots-moving-a-charge-points-state-1085).

```shell
ocpp-cp-sim cp snapshot export --cp-id CP001 [--out cp001.json] [--include-secrets]
ocpp-cp-sim cp snapshot import --cp-id CP002 --file cp001.json \
  [--replace] [--keep-open-session] [--keep-waiting-messages] \
  [--keep-reservations] [--keep-charging-profiles] [--keep-connection]
```

- `export` writes the file to `--out`, or to stdout, from the live station
  (connected or not). Secrets are left out unless `--include-secrets`; idTags
  are always in. It says so on stderr.
- `import` writes the file into an existing, disconnected station of the same
  OCPP version and connectors. It checks everything first and writes in one
  transaction. A station that already holds a stored state is refused unless
  `--replace`, which replaces everything the file covers. An open transaction
  and waiting messages in the file are dropped unless `--keep-open-session` /
  `--keep-waiting-messages`. Reservations and charging profiles in the file are
  left out, as after a restart, unless `--keep-reservations` /
  `--keep-charging-profiles`. The charge point stays disconnected unless
  `--keep-connection`, which goes on with the connection of the file. It prints what was left out on stderr.
- `--http-url` and `--http-basic-auth-user` / `--http-basic-auth-pass` choose
  the daemon (default `http://127.0.0.1:<default port>`).
- Exit status 0, or 1 with the reason on stderr and nothing changed.

### suite list

`ocpp-cp-sim suite list [--ocpp <1.6|2.0.1|2.1>] [--select <text>]... [--tag <tag>]... [--json]`
prints the bundled templates without connecting to any CSMS, so a team can see
what `suite run` can select before it writes a profile. One line per template:
id, the OCPP versions it is written for, the versions whose run without filters
starts it (`DEFAULT`), its tags, what it needs from a profile (`hook:<name>`
and `profile:<key>`, `?` when unknown) and the specification requirement ids it
checks. `--json` prints `{ version, templates[] }` with the same fields
(`hooks` and `profileKeys` are `null` when unknown).

Selection is the one of `suite run` (same `selectTemplates` and
`unmatchedFilters`): with `--ocpp` and a filter, exactly the templates a run
would select for that version. Two differences, both because nothing runs:
without any filter every template of the version is listed (not only the
default set), and without `--ocpp` the selections of all three versions are
united, so a value is unmatched only when no version has a match. A value that
matches nothing, a bad `--ocpp` or any other flag exits 2; a listing exits 0.

### suite run

`ocpp-cp-sim suite run` runs the bundled templates against one CSMS and exits
with a code for CI (#1164). It is a self-test of the simulator's own templates:
no OCA conformance claim. It takes the connection flags of a local charge point
(`--cp-id`, `--ws-url`, `--basic-auth-*`, `--security-profile`,
`--authorization-key`, `--tls-*`, `--header`, ...) and these of its own (every
flag that takes a value also takes the `--flag=value` form):

| Flag                        | Meaning                                                                                                                                                                                                                                                                                                                                               |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| --------------------------  | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--ocpp <1.6\|2.0.1\|2.1>`  | The OCPP-J version; an alias of `--ocpp-version OCPP-1.6J\|OCPP-2.0.1\|OCPP-2.1` (suite only; naming two different versions is an error)                                                                                                                                                                                                              |
| `--select <text>`           | Keep templates whose id contains the text; repeatable, any of them matches. `=<id>` matches the whole id (`=cert201-remote-start` skips `cert201-remote-start-stop`); a value with `*` (any run) or `?` (one character) is a glob over the whole id (`cert201-remote-*`). A value that matches no template (or is empty) exits 2                      |
| `--exclude <text>`          | Drop templates whose id matches the text, with the same matching as `--select` (substring, `=<id>`, glob); repeatable. Applied after `--select`, `--tag` and the default set. A value that matches no template written for the version (or is empty) exits 2, like a `--select` typo; excluding everything is the usual "no template selected" exit 2 |
| `--tag <tag>`               | Keep templates carrying every given tag; repeatable. Tags are optional template metadata. A tag nothing carries (or an empty one) exits 2                                                                                                                                                                                                             |
| `--template-timeout <s>`    | Cap per template, default 120, at most 2147483 (a timer longer than that would fire at once). The suite stops the template at the cap and it FAILs with "timed out after N s"; its station is closed                                                                                                                                                  |
| `--json`                    | One JSON object on stdout instead of the table                                                                                                                                                                                                                                                                                                        |
| `--junit <file>`            | Write a JUnit XML report (#1165)                                                                                                                                                                                                                                                                                                                      |
| `--html <file>`             | Write one self-contained HTML report (#1165)                                                                                                                                                                                                                                                                                                          |
| `--profile <file>`          | Run profile, YAML or JSON (#1166, below)                                                                                                                                                                                                                                                                                                              |
| `--summary <file>`          | Write a Markdown summary (counts, then FAIL, WARN and SKIP with reasons), escaped for Markdown; the [GitHub Action](github-action.md) appends it to the step summary (#1171)                                                                                                                                                                          |
| `--fail-on-skip`            | Exit 1 when any selected template was skipped; the summary, `--json` (`failOnSkip`, `exitReason`), JUnit and HTML say so. Recommended for CI (#1166)                                                                                                                                                                                                  |
| `--deviations <file>`       | Known-deviations ledger, YAML or JSON (see "Known deviations" below): a template that ends as the ledger lists it is `KNOWN` and does not fail the run                                                                                                                                                                                                |
| `--fail-on-stale-deviation` | Exit 1 when a listed template now passes, so the entry can go. Needs `--deviations` (or the profile key); without it the stale entry is a warning                                                                                                                                                                                                     |
| `--log-level <level>`       | Station log lines go to stderr from this level up (default `warn`), so stdout holds only the result                                                                                                                                                                                                                                                   |

Without `--select` and `--tag` the set is the `cert16-*` templates for 1.6 and
the `cert201-*` templates for 2.0.1; 2.1 has no default set, so it needs
`--select` or `--tag`. With either flag the filters apply to every template
written for the version.
`--exclude` then removes templates from whichever set that gave, for example
`--exclude cert16-tc07` for the default 1.6 set without the TC 07 templates.

Each template runs on a **fresh station** (same charge point id, new
connection). Registration is a setup step: BootNotification `Accepted`
continues; `Pending` is retried up to 3 times after the interval the CSMS gave
(clamped to 1-30 s; a Pending without an interval, or with 0, waits a default
of 10 s). The retry sends the station's own, unchanged BootNotification.
`Rejected`, a CALLERROR answer to it (the error code is in the message), no
answer within 30 s, an unreachable CSMS or a refused upgrade stops the whole run
as a setup error (the message comes from the same classification as `cp probe`).

Only the flags above and the connection/identity flags are accepted; a flag
that would do nothing here (`--trace-output`, `--log-file`,
`--scenario-template`, `--time-scale`, ...) exits 2 instead of being ignored.

A template whose connection to the CSMS drops during the run FAILs ("connection
lost"), unless the template causes or expects it (a Reset call, a
`connectionTrigger` node). SIGINT/SIGTERM (and SIGHUP, a closed terminal) stops the running template, closes the
station, prints the results gathered so far and exits 2; a second signal exits
at once. Text that came from the CSMS is printed with control characters
escaped (`\n`, `\x1b`), so it cannot forge lines or colours.

Outcome per template:

| Outcome | When                                                                                                                                                                                                                                                                |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PASS`  | the verdict is PASS, the run completed and at least one assertion passed                                                                                                                                                                                            |
| `WARN`  | the verdict is PASS and a warning-severity assertion failed                                                                                                                                                                                                         |
| `FAIL`  | the verdict is FAIL; **or BLOCKED** (the run errored, or the CSMS never sent what the template waits for), with the reason; the cap was hit; the connection was lost; the run was stopped; or the result is incomplete or unknown (no verdict, no passed assertion) |
| `SKIP`  | the template has no assertions                                                                                                                                                                                                                                      |
| `KNOWN` | only with `--deviations`: the template ended as the ledger lists it (`FAIL`, `WARN` or `SKIP`); it does not fail the run                                                                                                                                            |

Exit status: **0** no template failed (WARN and SKIP do not fail; a CI job that
must cover every template adds `--fail-on-skip`, which makes a skip exit **1**), **1** at
least one failed, **2** the run could not be completed: setup error, bad
arguments, nothing selected or every selected template skipped, interrupted. The results gathered before a setup error are
printed (and are in the `--json` object) all the same. A bad flag exits 2, not
the 1 the flag parser of a charge point uses.

`--json` prints `{version, csms, summary: {pass, fail, warn, skip}, results:
[{templateId, outcome, verdict?, runId?, reason?, skipReason?, durationMs,
assertions: [not-passed assertions]}], setupError?}`. The URL in `csms` and in
every message has its credentials removed.

**Transactions a template leaves running (#1202).** Some templates end while
their transaction is still running (`cert201-remote-start`, `cert201-reset-onidle`).
Closing the station, after the template's report was read (also after a FAIL, a cap
timeout and an interrupted run), ends every such transaction with the station's own
stop path: StopTransaction in 1.6, TransactionEvent Ended in 2.x, reason `Other` (and
trigger reason `AbnormalCondition` in 2.x): the stop is neither the EV driver's
(`Local`) nor the CSMS's (`Remote`), the reason the daemon uses for the same stop.
The connector state is not touched. The wait for the CSMS's answer is bounded
(`OPEN_TRANSACTIONS_WAIT_MS`, 4 s) and comes after the report: the end is in no
report, assertion or verdict of the template. A CALLERROR to the end, no answer in
time, or a connection that is gone each print one stderr note and the run goes on
(exit code unchanged). A transaction that cannot be sent because the connection is
down is not queued for later: the station is discarded. A template without a running
transaction sends nothing extra.

**Connecting the next template (#1172).** Every template opens a fresh station
with the same id, right after the previous one closed. A CSMS may still be
closing the previous connection and refuse the new one for a moment (CitrineOS
does for about 20 ms). `close()` therefore waits, bounded to 2 s, for the close
handshake before the next station opens, and a connect that fails after at least
one station of the run connected is retried: any failure counts, the pause
starts at 100 ms and doubles, and the whole retrying takes at most 5 s (an
interrupted run stops it at once). The diagnosis of the failure (the extra
connections of `probeConnection`) runs once, after the last attempt. A retried
connect prints one line to stderr, `suite: connecting <id> took N attempts in M
ms: ...`; it changes neither a verdict nor the exit code. The first connect of a
run is never retried: wrong credentials or a wrong URL are a setup error (exit 2) at once, and so is a CSMS that stays unreachable for the whole budget.

**Reports (#1165).** `--junit <file>` writes one `<testsuite>` per OCPP version
and one `<testcase>` per template. A FAIL has a `<failure>` with the failed
assertions (id, severity, detail) and the transcript frames their `frameRefs`
point at; a SKIP has `<skipped>` with the reason; a WARN passes and carries the
warning in `<system-out>`; a setup error is one extra testcase with an
`<error type="SetupError">`, so a CI viewer shows the run as red. `--html
<file>` writes one page with no script and no external asset (a
content-security policy forbids both): the summary, one row per template, and
for every FAIL / WARN the failed assertions and the ten transcript frames around
the first one a failed assertion points at. Both are written even after a setup
error (with what was gathered); a file that cannot be written ends the run with
exit 2. A template that declares `specRefs` (specification requirement ids, see
[scenario templates](scenario-templates.md#specification-coverage)) has them
printed next to its FAIL / WARN in the terminal, and in `--json` (`specRefs`),
JUnit, HTML and the Markdown summary (a Requirements column). The JSON-Lines / RPC `scenario_report` takes `format: "junit"` too and
returns the stored run as a one-testcase JUnit document
([control plane](../concepts/control-plane.md#cp-command-methods)).

**Redaction.** Redaction works on the free-text values of the result (the CSMS
text, reasons, assertion descriptions and details, run errors, transcript
strings and the station log lines on stderr), before a renderer writes the
terminal table, `--json`, JUnit or HTML, and never on the finished text. The
outcomes, ids, keys, counts, exit code and markup are decided and built on the
real data, so a secret such as `FAIL`, `0` or `a<b&"c` cannot change a verdict,
a count or the exit code, and cannot break the JSON or the XML; the XML and HTML
are escaped after the redaction. It removes the Basic Auth password and
`user:password`, the userinfo of `--ws-url`, the `--authorization-key` and the
password a station derives from it, the values of credential-looking `--header`
names, and for `Authorization: Basic ...` what the value decodes to. Every
`--header` value is treated as a secret, whatever its name (`X-Custom` can carry
a credential): the only values kept are a few ordinary words (`true`, `false`,
`null`, `none`, `yes`, `json`, `text`, `utf-8`, `gzip`, `close`, `keep-alive`)
under a header whose name does not say credential, because removing them would
shred every text they occur in; a value shorter than four characters follows
the short-secret rule below. The Basic header is registered in the form the
station sends (latin-1 `btoa`, as core builds it) and in UTF-8, so a hex
`--authorization-key` or a non-ASCII password is covered too. The userinfo of a
URL ends at its last `@` before the first `/`, `?` or `#`;
each in its raw, URL-encoded (upper and lower case), JSON-escaped,
XML/HTML-escaped, Base64 (with and without padding) and Base64url form. It also
removes credentials embedded in URLs, secret-looking query parameters and
`Authorization` header values, from any text, including what the CSMS sends
back. A secret of four or more characters is removed wherever it occurs; a
shorter one only where it stands alone as a token (not touching a letter, digit
or underscore), because inside a word or number it would shred the text. A very
short secret therefore cannot be hidden inside a longer word: use a longer one.
Transcript payloads are redacted by key name by the simulator already. The
messages of the flag parser name the flag, never the value it was given. What a
CSMS sends is untrusted: it reaches the XML and HTML escaped, and characters
XML 1.0 cannot carry are replaced by U+FFFD. A report file that cannot be
written is found out before the first template runs (exit 2), and the file is
replaced at once by a valid report that says the run did not finish, so a run
that is killed never leaves the report of an earlier run. In the terminal,
`escapeControl` also escapes U+FFFE, U+FFFF and the bidirectional controls
(U+202A to U+202E, U+2066 to U+2069); HTML replaces the characters HTML does not
allow (NUL, ESC and the other controls, noncharacters) with U+FFFD. A token on
the command line that is neither a known flag nor the value of one (`suite run
foo`, `-s tc001`) is exit 2, never ignored. The redaction is linear in the size
of the text: a megabyte of CSMS text costs milliseconds.

**Response validation (#1167).** `suite run` runs every template with
`validateResponses` set to `failing`: a CSMS CALLRESULT that does not match the
response schema of its action, or a CALLERROR with an error code the version
does not know or without an `errorDetails` object, FAILs the template
(assertion `csms-response-schema`). `--lenient` makes it a WARN. The
BootNotification answer of the setup gate arrives before a run starts, and the
run only judges frames captured during it, so the in-process driver judges that
answer too, with the same function (`validateCsmsResponses`) and the same rule:
a violation there FAILs (or with `--lenient` WARNs) the template that follows.
The violations appear as the failed assertion in the terminal output,
`--json`, JUnit and HTML; their frame reference is `-1` for the boot answer,
which is not in the run's transcript. Other entry points keep their verdicts
(the default there is `report`).

**Known deviations (`--deviations <file>`).** A real CSMS fails some templates for
accepted reasons. The ledger is the same file as `e2e/csms-peers/*/deviations.yaml`
(format and rules: [CSMS peers](csms-peers.md#the-known-deviations-ledger)); a
JSON file works too, since JSON is YAML. It lists only the deviations:

```yaml
deviations:
  - template: cert201-data-transfer
    ocpp: "2.0.1" # 1.6, 2.0.1 or 2.1: entries of another version are ignored
    expected: FAIL # FAIL, WARN or SKIP
    reason: the CSMS answers Accepted for an unknown vendor id
    link: https://example.test/issue/12 # optional
    assertions: [data-transfer-rejected] # optional (FAIL / WARN): the ids that fail
```

- A template that ends with its listed outcome (and, when the entry lists
  `assertions`, with exactly those assertions failing) becomes `KNOWN`: it is counted
  apart (`known` in `summary` of `--json`, a column in the Markdown summary), shown
  with the ledger's reason and link in the table, `--json` (`deviation`), JUnit
  (a `<skipped>` element, so a CI viewer shows it as not run rather than red),
  the HTML and the Markdown summary, and does not fail the run.
- A template with **another** non-PASS outcome than the listed one, or with
  other failing assertions than the entry's `assertions`, stays a failure, and
  its reason says what the ledger lists. A template that is not listed is judged
  as before. An entry without `assertions` matches any failure of its outcome; it
  is deprecated, and the run prints a `Warning:` line for it.
- A listed template that now **PASSes** is stale: a `WARNING` line in the summary
  and a `staleDeviations` list in `--json`. It does not fail the run unless
  `--fail-on-stale-deviation` is given, which exits 1.
- Entries of another OCPP version, and of templates this run did not select, are
  ignored: unlike `scripts/check-suite-deviations.ts`, which checks a full run, a
  `--select` run is not an error for the entries it leaves out.
- A ledger that is unreadable or malformed (unknown key, wrong value, an entry
  listed twice) is exit 2, before anything connects. Without `--deviations`
  nothing changes: every output is the same as before.
- Profile keys: `deviations: <path>` (relative to the profile file; `--deviations`
  wins) and `fail_on_stale_deviation: true`.

**Run profile (#1166).** `--profile <file>` reads a YAML or JSON file:

```yaml
station: { vendor: Example, model: SuiteStation, serial: SUITE-0001 }
id_tokens: { valid: "CERT010", invalid: "REFUSED01" } # free-form names
connector_id: 1
evse_id: 1
default_timeout: 120 # seconds per template
hooks_timeout: 30 # seconds per hook
deviations: known-deviations.yaml # optional ledger, relative to this file
hooks:
  remote_start: curl -fsS -X POST "https://csms.example.com/admin/start?cp=$OCPP_CP_ID&token=$OCPP_ID_TOKEN"
```

A complete example for a REST-driven CSMS, covering the calls of
`scripts/steve-verify`, is `docs/examples/suite-profile-rest.yaml`. Its hooks use `curl` and `jq`, so it is meant for a host that has both; in the GitHub Action or the Docker image, which have neither, see [the hook notes](github-action.md#hooks).

- **Checked before anything connects.** An unknown key at any level, a value of
  the wrong type (an id token must be a string: quote `0123`), a duplicate key,
  an unreadable file or a file that is not YAML or JSON is exit 2. The message
  names the key and what is wrong (`hooks.remote_start: must be a non-empty
string`), a YAML syntax error names the line; no value is ever printed, since
  a profile holds tokens and commands. `id_tokens` and `hooks` have free-form
  names; a hook name that is not in [the documented list](scenario-templates.md#hook-names)
  is a warning on stderr, because no bundled template calls it. A profile file
  is at most 1 MiB, with at most 100 `hooks` and 100 `id_tokens`; `default_timeout`
  and `hooks_timeout` are at most 2147483 seconds (a longer timer would fire at
  once); a YAML alias bomb is exit 2. Every problem is one line of the message.
- **Precedence.** A flag on the command line wins over the profile, the
  profile wins over the defaults. `station.vendor` / `station.model` give way
  to `--vendor` / `--model`; `station.serial` is the BootNotification
  `chargePointSerialNumber`; `connector_id` is the connector the templates run
  on (raised above `--connectors` if needed, an error if `--connectors` is given
  and is lower); `default_timeout` is the cap per template unless
  `--template-timeout` is given. `evse_id` is the value of `OCPP_EVSE_ID`.
- **What templates read.** `$from: "profile.<key>"` reads the profile as the
  run sees it: everything except `hooks`, whose commands may hold a token and
  would otherwise be readable into a frame sent to the CSMS.
- **SKIP.** With a profile, a template whose hook names are not under `hooks`,
  or whose `$from: "profile.…"` keys the profile lacks (`scenarioNeeds`), is
  SKIP, naming each missing hook or key; no station is opened for it. A template
  that names a hook which is not in [the documented list](scenario-templates.md#hook-names)
  is SKIP too, even with a `default` hook, so a misspelt name never runs a call
  nobody specified. Without
  `--profile`, hooks are hints and a CSMS-waiting template waits for a call you
  cause yourself, as before. **A partly skipped run is flagged**: the summary
  ends with `WARNING: N of M templates were SKIPPED, so this run does not cover
them.` and the reasons grouped with counts, `--json` has `coverage:
{selected, evaluated, skipped}`, the HTML report has a banner and the JUnit
  `<properties>` a `skipped-templates` entry. A run in which every template is
  skipped is exit 2. A skip alone is not a failure, so the exit status stays 0;
  **use `--fail-on-skip` in CI**: any skipped template then exits 1, with the
  reason in every output.
- **Shell hooks.** A `hook` on a CSMS-waiting node makes the driver run the
  profile's command, then wait for the call it should cause; only calls that
  arrive after the hook started count. The command is run as `sh -c`, in its own
  process group, with no stdin and stdout discarded. The whole group is killed
  after `hooks_timeout` (default 30 s), when the node stops waiting, when the
  run is stopped or interrupted (SIGINT/SIGTERM/SIGHUP), and when the shell exits, so a
  child left in the background does not outlive it (a child that calls `setsid`
  escapes, and nothing can follow it). A non-zero exit or a timeout fails the
  template with the exit code and the last 2000 characters of stderr, escaped
  and redacted like any CSMS text.
- **Environment.** `OCPP_CP_ID`, `OCPP_CONNECTOR_ID`, `OCPP_EVSE_ID`,
  `OCPP_ID_TOKEN` (the running transaction's token, else `id_tokens.valid`) and
  `OCPP_TRANSACTION_ID` (empty when none). The values reach the command only as
  environment variables, never inside the command string, so a transaction id
  that came from the CSMS cannot become shell syntax (quote the variable:
  `"$OCPP_TRANSACTION_ID"`). **Hooks inherit the whole environment of the
  process that runs `suite run`**; the simulator adds no variable of its own
  (not the Basic Auth password, not the authorization key).
- **One generic hook (#1166).** The driver also tells a hook which call the
  template waits for, so one command can serve every hook name:
  `OCPP_TEMPLATE_ID`, `OCPP_CALL_ACTION` (e.g. `RemoteStopTransaction`) and
  `OCPP_CALL_PAYLOAD` (the JSON of the template's example for that node, whole:
  never cut at a length limit; a payload over 100,000 bytes is an error instead).
  `<transactionId>` is filled with the running transaction (a number on 1.6, a
  string on 2.x), `<now+Ns>` with a time N seconds ahead, `<uploadUrl>` and
  `<firmwareUrl>` with the profile keys `upload_url` and `firmware_url`. What
  cannot be filled is never sent as a literal: `OCPP_CALL_PAYLOAD` is empty and
  `OCPP_CALL_ERROR` says why (no transaction, no example for the node). A template
  whose call needs `upload_url` or `firmware_url` that the profile lacks is SKIP,
  naming the key. A hook named `default` runs for every hook name that has no
  command of its own, so no template is SKIP for a missing hook name.
  On OCPP 1.6, when the station has sent StartTransaction and the CSMS has not
  answered yet, the driver waits for the transaction id before it starts the
  hook (at most half of `hooks_timeout`, counted within it, ended with the node);
  with no transaction the hook starts at once with an empty id. Calls that
  arrive during that wait do not count.

  ```yaml
  hooks:
    default: >-
      curl -fsS -X POST -H 'Content-Type: application/json'
      -d "{\"cpId\":\"$OCPP_CP_ID\",\"action\":\"$OCPP_CALL_ACTION\",\"payload\":$OCPP_CALL_PAYLOAD}"
      "$CSMS_API/command"
  ```

- **Never build JSON around a variable.** A 2.x transaction id and an id token
  are free strings, and a 1.6 id is whatever the CSMS answered. Shell quoting
  keeps them from becoming shell syntax but not from changing a JSON body written
  as `"{\"transactionId\":$OCPP_TRANSACTION_ID}"`. On 1.6 `OCPP_TRANSACTION_ID`
  is set only when the id is a whole number; otherwise it is empty and
  `OCPP_CALL_ERROR` says why. Post `$OCPP_CALL_PAYLOAD` as it is, or build a
  different body with `jq -n --arg k "$OCPP_ID_TOKEN" '{idTag:$k}'`
  (`docs/examples/suite-profile-rest.yaml` does).

- **Connector and EVSE.** `connectorId` in a call example that equals the
  template's own `1` becomes the run's `connector_id`, and on 2.x `evseId` /
  `evse.id` the profile's `evse_id`. Other values (`0`, the unknown connector of
  a probe, a reservation id) are left alone.
- **Secrets from the environment (#1171).** `suite run` reads
  `OCPP_CP_BASIC_AUTH_PASSWORD` as `--basic-auth-pass` and
  `OCPP_CP_AUTHORIZATION_KEY` as `--authorization-key` when the flag is not
  given (a flag wins). No other command reads them. The values are redacted like
  the flags' (they are in the run's options), and keep a secret off the command
  line, which the [GitHub Action](github-action.md) relies on.
- **Id token roles.** A cert template names the role of each id token it uses in
  `csmsExpectations.tokens` (`valid`, `invalid`, `expired`, `blocked`, `list_a`,
  `list_b`, `list_c`). When the profile has that name under `id_tokens`, the
  driver replaces the template's token, whole-token, by the profile's in the
  scenario, its assertions and the example payload, and `OCPP_ID_TOKEN` is the
  token the template uses. A role the profile lacks leaves the template's token.
  On OCPP 2.x the type of the token follows the token: `ISO14443` when it is
  hexadecimal, `Local` otherwise.
  Without `--profile` nothing changes.
- **Redaction.** The hook command lines are never printed. They, the
  credential-looking parts of them (`token=…`, `Bearer …`, `user:pass@host`,
  and `-u user:pass` as an option of `curl` only), the userinfo and the query
  values of `upload_url` / `firmware_url` (host and path stay), and the value of
  an environment variable they refer to are added to the secrets that are removed from every
  output, so a hook that echoes its command (`set -x`) or a variable on stderr
  does not leak it. A variable whose name looks like a credential (`TOKEN`,
  `KEY`, `SECRET`, `PASS`, `AUTH`, ...) is always removed, however short; any
  other only when its value has 8 characters or more and is not a plain URL
  without userinfo or query, so `connector 1` and the CSMS address stay
  readable. The stderr tail of a hook is redacted on a longer stretch and cut
  afterwards, so a secret is not left as the rest of itself. This is best effort: keep the secret itself in the
  environment, not in the file. **Id tokens are not redacted**: they are the
  identifiers a report is about (a refused token appears in an assertion's
  detail), and the transcript carries them as the CSMS saw them; do not use a
  production credential as an id token.
- **Where hooks run.** Only in the process that started `suite run`; see
  [Access control](../concepts/access-control.md#hooks-run-only-in-the-process-that-starts-the-run).

Many bundled templates wait for a call the CSMS has to send (RemoteStart,
Reset, ...): without a profile whose hooks cause them they wait for a call you
make by hand and end BLOCKED (FAIL) when the cap runs out. The runner is
described, with the seam it uses, in
[Suite runner and the StationDriver seam](suite-driver.md).

In the Docker image, `suite` and `cp` as first argument run the CLI, like
`analyze` does ([Docker image](docker-image.md)).

### Behavior code: `--behavior` and `behavior build`

> Needs Bun: on Node, `--behavior` and `behavior build` fail with a "needs Bun" message (see [Runtimes](#runtimes)).

A [behavior](../concepts/charger-engine.md#behavior-api) is a TypeScript or
JavaScript module whose default export is a behavior (`{ api: 1, id, requires?, onCall?, on?, beforeSend?, main?, onResume? }`)
or an array of them. It answers CSMS CALLs and drives the station through a narrow `ctx` port. **`api: 1` is a
preview** ([Stability](../concepts/charger-engine.md#stability) lists the experimental members: `ctx.raw`,
`ctx.setConnectorStatus`, `onResume`, `useBehavior`, the browser loader). What the station does without any
behavior is in [Default behaviors](default-behaviors.md); which of a scenario, a policy and a behavior answers a
CALL is in [Who answers an inbound CALL](../concepts/call-precedence.md); whether to write JSON or code is in
[Scenario or behavior?](../analyses/scenario-or-behavior.md).

```shell
ocpp-cp-sim --cp-id CP001 --ws-url ws://localhost:9000 --behavior examples/behaviors/flaky-firmware.ts
ocpp-cp-sim behavior build examples/behaviors/flaky-firmware.ts --out dist/flaky-firmware.js
```

- `--behavior <file>` (repeatable) bundles the file with `Bun.build` (TypeScript is read directly, relative
  imports are followed, `k6/*` stays external), imports it and loads every behavior onto every charge point
  the process runs: the one of a single-CP session, and in a daemon the bootstrap, the restored and the ones
  created over RPC. A file that does not load (syntax error, bad default export, a duplicate id, an id starting
  with `default.` or naming an object member, an unknown `requires`, a physical verb or `ctx.raw` used without
  `physical` / `raw-frames` listed, `mode: "extend"` on an action with [no default](default-behaviors.md#actions-with-no-default),
  a `requires` the station cannot meet) stops the start with exit code 1 and the file's name.
- **`after` and the answer.** An `after` returned with an answer runs once that answer settled on the wire, and is
  skipped with a warning when it was not delivered (a closed or changed connection): do not hang a reboot you
  need on an answer the CSMS may not have got. `after` does not keep the rule busy.
- **Disable a default.** There is no `disable` mode: replace the action with the valid answer and no follow-up,
  `onCall: { UpdateFirmware: { mode: "replace", handle: (_req, ctx) => ({ response: ctx.accepted("UpdateFirmware") }) } }`
  (the station answers and does nothing else), or `{ noResponse: true }` to stay silent, or `{ error: { code:
"NotSupported", description: "…" } }`. For a station-initiated message (Heartbeat, MeterValues, StatusNotification)
  use `beforeSend: { Heartbeat: () => ({ drop: true }) }`; the station then never gets an answer to it, and what that
  breaks (a dropped `StartTransaction` leaves the transaction without a CSMS id) is yours. More recipes:
  [Scenario or behavior?](../analyses/scenario-or-behavior.md#recipes).
- **The code runs with this process's full authority.** It comes from the command line and nowhere else:
  Socket.IO, MCP and OCPP carry data, never code, and there is no RPC method that loads a behavior. A scenario
  that arrives over `load_scenario` with fields that look like code is stored or refused as data
  (`behaviorCodeIsNotRemote.bun.test.ts`).
- A **daemon** (`--daemon`, `--http-port`, `--web-console`) additionally needs `--allow-behavior-code`, and
  refuses `--allow-behavior-code` together with `--unsafe-remote`: a daemon that runs code from disk must not
  also drop its network protections. Both refusals exit with code 1 and say which flag to remove. The flag
  has no effect on a single-CP session. `--behavior` is refused with `--send`, `--stop` and `--events`.
- `behavior build <file> [--out <file>]` (`-o` too) type-checks the behavior (strict, **ES2017 libraries only**, so
  `AbortController`, `structuredClone`, `performance` and the like are errors, as on k6; `k6` and `k6/*` need no
  types), then writes one ESM bundle with ES2017 output and `k6/*` external. Default output: `<name>.bundle.js`
  next to the source. It fails, naming `file:line:column`, on `for await`, async generators and `using` /
  `await using`, in the file or in anything it imports: k6 hangs silently on them. The syntax check runs
  before the type check, because the ES2017 library turns the same constructs into confusing "cannot find
  name" errors.
- The ESLint config `@ocpp-cp-simulator/contracts/eslint-behavior` (`packages/contracts/eslint/behavior.js`, a flat
  config array) reports `Date`, `performance`, `Math.random`, `crypto.randomUUID`, timers, module-scope `let` /
  `var`, module-scope empty arrays / objects and `new Map` / `Set`, and the three syntaxes above. Spread it
  after your own TypeScript parser setup.
- `examples/behaviors/flaky-firmware.ts` is a template (UpdateFirmware with a seeded failure) and
  `flaky-firmware.bun.test.ts` beside it shows the same-seed test on `runBehavior()`.
- A behavior's `ctx.state` and the notification statuses survive a restart with `--state-db`:
  [State persistence](../concepts/state-persistence.md).
- **Event hooks and `beforeSend`.** `on: { connectorStatus, transactionStarted, transactionStopped, connected,
disconnected, callResult, callReceived }` observes the station (after the turn that caused the event, never
  nested in it, not awaited, a throw is logged and changes nothing) and `beforeSend: { MeterValues(payload, ctx)
{ … } }` rewrites or drops (`{ drop: true }`) a station-initiated CALL before it is queued, synchronously;
  `ctx.accepted("UpdateFirmware")` / `ctx.rejected(…)` return the valid canned response of this station's OCPP
  version. Details and decisions: [Charger engine](../concepts/charger-engine.md#event-hooks-behavioron) and its [migration history](../analyses/charger-engine-migration.md#stage-e-hooks-send-interception-assignment-reload);
  `examples/behaviors/disconnect-on-charging.ts` is a template using hooks and `beforeSend`.

#### Choosing behaviors per charge point and reloading them

`--behavior` files go into a **library**, by behavior id. Without further flags every charge point runs every
loaded behavior (as before). To give charge points different behaviors:

```shell
# one charge point, only one of the two loaded behaviors
ocpp-cp-sim --cp-id CP001 --ws-url ws://localhost:9000 \
  --behavior a.ts --behavior b.ts --use-behavior b

# a daemon: charge points pick theirs by id over the control plane (ids only, never code)
ocpp-cp-sim --http-port 8080 --allow-behavior-code --watch-behaviors --behavior a.ts --behavior b.ts
#   cp.create { cpId, wsUrl, behaviors: ["a"] }   cp.behaviors.set { cpId, behaviors: ["b"] }
```

- `--use-behavior <id>` (repeatable) selects the behaviors of the charge points the command line itself
  starts (`--cp-id`, `--cp-count`); for one the state database restored under that id it replaces the stored
  selection (logged); it needs `--behavior` and `--cp-id`. An unknown id stops the start with
  exit code 1 and `Unknown behavior id "x"; loaded behaviors: a, b`. Charge points created later choose with
  the `behaviors` parameter of `cp.create` / `cp.create_many` / `cp.update` / a blueprint, or `cp.behaviors.set`
  ([Control plane → Behaviors](../concepts/control-plane.md#behaviors)).
- `--behavior-params <id>=<json file or inline json>` (repeatable, one per id) sets the params of a behavior on
  the same charge points: `<id>` is a loaded behavior or a built-in `default.*` one. A value that starts with `{`
  is inline JSON, anything else is the path of a JSON file; it must be an object. It needs `--cp-id`, and a
  `--behavior` is needed only for a loaded behavior (`default.*` ids need none). The object is checked against
  the behavior's params schema (`behavior.list`); a value that does not fit, an unknown key, an id the charge
  point does not run or JSON that is not an object stops the start with exit code 1 and the reason, and nothing
  is converted. JSON only: a string in it is never evaluated.

  ```shell
  ocpp-cp-sim --cp-id CP001 --ws-url ws://localhost:9000 \
    --behavior-params 'default.firmware={"stepMs":500,"failAt":"InstallationFailed"}' \
    --behavior-params default.reset=./reset-params.json
  ```

- `--watch-behaviors` re-bundles a behavior file when a file in its directory changes (150 ms debounce) and
  applies the new version without a restart; the daemon method `behavior.reload` does the same on demand
  (only with `--watch-behaviors` or `--allow-behavior-reload`) and accepts no path or code. A file whose bundle did not change is
  not imported again. A top level that has not finished after 2 s fails the reload. Reload is atomic per file (a file that fails to build or load keeps the old version
  and logs the error), exchanges in flight finish on the old code, `ctx.state` stays, and a running `main` is
  asked to stop (`ctx.stopping`) and gets 5 s before the new `main` starts. A reload cannot add or remove
  behavior ids (restart for that). Each reload imports a fresh bundle from a new temporary directory, which is
  removed afterwards, so the runtime's module cache never serves an old version.

### vehicle import

`ocpp-cp-sim vehicle import (--variant-file <file> [--curves-file <file>] | --variant <id>) [--source-record <key>] [--curve <id> | --no-curve] [--id <id>] [--name <name>] [--output <file>] [--json]`
imports one [Open EV Directory](open-ev-directory.md#command-line-import)
vehicle into a vehicle profile file (#458). It reads saved API answers
offline, or fetches them with the key from `OED_API_KEY` / `OED_API_KEY_FILE`.
Without both picks it lists the candidates and exits 2.

### blueprint import-oecs

`ocpp-cp-sim blueprint import-oecs <file> [--ocpp-version <v>] [--id <id>] [--name <name>] [--uri <uri>] [--output <file>] [--json]`
converts one OECS charger model document (2.0.0 or 2.1.0) into a blueprint
JSON (#331). The provenance holds the SHA-256 of the file, and the report
lists the document parts the blueprint does not carry. It reads local files
only. Exit 1 on refusal, with the JSON Pointer of each problem and, for an
ambiguous OCPP version, the candidates. Mapping rules:
[OECS as a charger model source](../analyses/oecs-as-a-charger-model-source.md#the-importer-first-slice).

### export-k6

Export a scenario, behavior code or both as a runnable [k6](https://k6.io) load-test bundle (#1126):

```shell
ocpp-cp-sim export-k6 --scenario charge.json -o loadtest/
CSMS_URL=wss://csms.example.com/ocpp CHARGERS=200 DURATION=5m k6 run loadtest/script.js
```

The export runs **the simulator's own engine**: `engine.js` is the real `ChargePoint`, `ScenarioExecutor` and
charger engine of `packages/core`, bundled for k6's JavaScript engine (Sobek) by
[`packages/k6-host`](../../packages/k6-host/). There is no second implementation of scenario semantics. Every node
type, wait, behavior, configuration key and CSMS-initiated call works exactly as in the daemon, because it is the same
code (the golden-wire suite pins it for both). Requires k6 >= v1.6.0 (the stable `k6/websockets` module). OCPP 1.6J
only: `--ocpp-version` accepts `1.6` and refuses anything else, as it always did; the bundle leaves out the OCPP
2.0.1 / 2.1 schemas, X.509 and the SOAP stack, which a 1.6J station over `ws://` / `wss://` never reaches.

| Flag                    | Meaning                                                                                                         |
| ----------------------- | --------------------------------------------------------------------------------------------------------------- |
| `--scenario <file>`     | Scenario JSON from the simulator (schema-validated).                                                            |
| `--behavior <file>`     | [Behavior code](#behavior-code---behavior-and-behavior-build); repeatable. Alone or together with `--scenario`. |
| `-o`, `--out <dir>`     | Output directory (default `k6-loadtest`).                                                                       |
| `--chargers-per-vu <n>` | Charge points one k6 VU drives (default 50); `CHARGERS_PER_VU` overrides it at run time.                        |
| `--ocpp-version <v>`    | `1.6` only.                                                                                                     |
| `--force`               | Overwrite a non-empty output directory.                                                                         |

The output directory holds `engine.js` (the bundle, about 1.3 MB), `script.js` (k6 `options`, metrics, wiring),
`scenario.json`, `behaviors/*.bundle.js` (when `--behavior` is given), `ids.example.json` and a README with the full
environment-variable reference.

#### Run-time environment

| Variable                                                     | Default         | Meaning                                                                                                              |
| ------------------------------------------------------------ | --------------- | -------------------------------------------------------------------------------------------------------------------- |
| `CSMS_URL`                                                   | required        | Base `ws://` / `wss://` URL; the charge point id is appended as a path segment                                       |
| `CHARGERS`                                                   | `10`            | Charge points in the **whole** test (all k6 instances together)                                                      |
| `CHARGERS_PER_VU`                                            | `50`            | Charge points per VU. 50 to 100 is the sweet spot: a VU costs 10-20 MB, 200 in one VU ran 20-25 % slower             |
| `PROFILE`                                                    | `steady`        | `steady`: run the scenario again until `DURATION`; `once`: one run; `soak`: one run, stay connected until `DURATION` |
| `DURATION`, `RAMP_DURATION`                                  | `5m`, `30s`     | Run length after the ramp; connect starts are spread evenly over the ramp                                            |
| `CP_ID_PREFIX`, `CP_ID_PAD`, `CP_ID_OFFSET`                  | `CP-`, `5`, `0` | Ids are `<prefix><index + 1 + offset>`, zero-padded                                                                  |
| `CP_IDS_FILE`                                                | none            | JSON array of `{ "cpId", "basicPassword"? }`, one entry per charger                                                  |
| `BASIC_AUTH_PASSWORD`, `SEED`, `METER_VALUE_SAMPLE_INTERVAL` | none            | Shared Basic password (security profile 1); seed of the random streams (per charge point); sampling interval         |

The old `PROFILE=spike` and `VUS` / `CP_ID_TEMPLATE` variables are gone: ramp with `RAMP_DURATION`, size with `CHARGERS`.

#### One fleet over several k6 instances

A charger's id comes from k6's **test-wide** VU id (`exec.vu.idInTest`), which `--execution-segment` allocates
consistently across instances, so the instances of one distributed test never share an id: run the same script with the
same environment everywhere, set `CHARGERS` to the whole fleet and let k6 split the VUs
([Distributed load tests with the k6 operator](../analyses/distributed-load-tests-k6-operator.md)). Verified with two
local k6 instances on complementary segments by `scripts/verify/k6/smoke.ts`, which CI runs on every pull request:
20 chargers, 20 distinct ids, none connected twice.

#### Metrics

Fed directly from the frames the socket writes and reads (`ChargePoint.onWireFrame`), not from log lines:

| Metric                                            | Kind                    | Tags / meaning                                                                                                                                                          |
| ------------------------------------------------- | ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ocpp_calls`, `ocpp_errors`, `ocpp_call_duration` | counter, counter, trend | by `action`: CALLs the station sent, CALLERRORs received, time to the answer                                                                                            |
| `ocpp_csms_calls`                                 | counter                 | by `action`: CALLs the CSMS sent to a charge point                                                                                                                      |
| `ocpp_boot_time`, `ocpp_boot_rejected`            | trend, counter          | BootNotification round trip; a boot the CSMS did not accept                                                                                                             |
| `ocpp_scenario_cycles`, `ocpp_scenario_duration`  | counter, trend          | scenario runs finished, and their duration                                                                                                                              |
| `ocpp_assertions`, `scenario_success`             | rate                    | scenario assertions (tag `assertion`) evaluated by core's own engine; runs that completed with every assertion passing (threshold `rate>0.99` when there is a scenario) |

#### Cost, and why it is accepted

The price of running the real engine is weight. Measured on k6 v2.4.0 (OCPP 1.6J, `ws://`, a charge-and-meter loop;
[the numbers](../analyses/distributed-load-tests-k6-operator.md#sizing)): about **2 MB of memory per running charge
point** and about **0.6 ms of CPU per OCPP message**, against 0.25-0.3 MB and 0.2-0.4 ms for the hand-written
runtime this replaced; 1,000 chargers need about 2 GB and 0.7 cores. The project chose that over keeping two engines
(#1126): scale comes from running k6 distributed, not from a thinner station. There is no light mode.

#### Behaviors: `export-k6 --behavior`

```shell
ocpp-cp-sim export-k6 --behavior examples/behaviors/flaky-firmware.ts -o loadtest/
CSMS_URL=ws://localhost:9000/ocpp CHARGERS=5 DURATION=30s k6 run loadtest/script.js
```

`--behavior <file>` (repeatable) exports [behavior code](#behavior-code---behavior-and-behavior-build). The file is
type-checked and bundled as by `behavior build` (ES2017, `k6/*` external; the syntax k6 hangs on is refused), the
bundle is copied to `behaviors/`, and `script.js` imports it statically (nothing is loaded by name at run time). Every
charge point of the export loads every behavior through `ChargePoint.loadBehavior`, exactly as the daemon does, so
all of `ctx` works, including `ctx.connector`, the physical verbs, `mode: "extend"` and `ctx.defaultBehavior`, and
responses are schema-checked like anywhere else. The export checks at export time what `loadBehavior` checks at run
time (`requires`, rules, `beforeSend`) on a throwaway OCPP 1.6J station and refuses a behavior that cannot load, with
the file, the id and the reason named; two behaviors with one id are refused too. A bundle that imports `k6` modules
cannot be inspected at export and is refused with that reason. With behaviors only, the charge points connect, boot
and run the behaviors until `DURATION`. `SEED` seeds `ctx.random` with the same algorithm and key as the simulator.

Measured results of the earlier, hand-written behavior host are in
[Charger engine migration → Verification results](../analyses/charger-engine-migration.md#verification-results);
that host is gone (#1126).

#### What the export does not do

- OCPP 2.0.1 / 2.1 (the bundle is the lean 1.6J build) and SOAP.
- Per-charge-point client certificates: k6 configures `tlsAuth` per domain, not per VU.
- The Socket.IO control plane, persistence and the run recorder: a k6 charge point is in-memory and starts fresh.
- Real-time only: the engine runs on k6's timers (`SEED` makes the random draws repeatable, not the schedule).

## Events

Events are emitted in all modes:

- REPL shows formatted text.
- JSON Lines mode emits JSON event lines.
- Daemon mode emits Socket.IO `event` envelopes with `kind: "cp"` or
  `kind: "registry"` (see [Control plane → Event push and rooms](../concepts/control-plane.md#event-push-and-rooms)).

| Event                            | Data Fields                                                   | Description                                                                                                                                                                                                                                                                                                                                     |
| -------------------------------- | ------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `connected`                      | -                                                             | WebSocket to the CSMS opened — transport only, not registration: see `boot_notification`                                                                                                                                                                                                                                                        |
| `boot_notification`              | `status`, `interval`, `currentTime`                           | Answer to BootNotification.conf processed: `status` is `Accepted` / `Pending` / `Rejected`, `interval` and `currentTime` the CSMS's. Once per BootNotification.conf, after `connected` and before its status changes (#395)                                                                                                                     |
| `disconnected`                   | `code`, `reason`                                              | Disconnected from CSMS. Once per socket, before the `connected` of the socket that replaces it; a reset of an open socket reports `code` 1005 (see [Log format](../concepts/log-format.md#websocket-close-lines), #478)                                                                                                                         |
| `status_change`                  | `status`                                                      | Charge point status changed                                                                                                                                                                                                                                                                                                                     |
| `error`                          | `error`                                                       | Error occurred. A WebSocket close raises one only when the CP did not ask for it (not a disconnect, reset or network-sim cut) and its code is neither 1000 nor 1005 (#474); the next boot clears it with `""`                                                                                                                                   |
| `connector_status`               | `connectorId`, `status`, `previousStatus`                     | Connector status changed                                                                                                                                                                                                                                                                                                                        |
| `status_notification_suppressed` | `connectorId`, `from`, `to`, `reason`                         | A status change outside the OCPP 1.6 §4.9 table was applied locally (a `connector_status` precedes it) but its StatusNotification was not sent: the capability profile sets `statusTransitions: "enforce"`; `reason` is `invalidTransition` ([Status transitions](../concepts/call-precedence.md#status-transitions-statustransitions), #618)   |
| `transaction_started`            | `connectorId`, `transactionId`, `tagId`                       | Transaction started. On OCPP 1.6 it is emitted twice: once with the local placeholder id `0`, again with the id `StartTransaction.conf` assigned — whatever integer that is, `0` included (#328). Tell the two apart by order, never by value. On OCPP 2.x `transactionId` stays `0`, and `cpTransactionId` is the id in the TransactionEvents. |
| `transaction_stopped`            | `connectorId`, `transactionId`                                | Transaction stopped. On OCPP 2.x with `cpTransactionId`, as above                                                                                                                                                                                                                                                                               |
| `meter_value`                    | `connectorId`, `meterValue`                                   | Meter value updated                                                                                                                                                                                                                                                                                                                             |
| `scenario_started`               | `connectorId`, `scenarioId`                                   | Scenario execution started                                                                                                                                                                                                                                                                                                                      |
| `scenario_completed`             | `connectorId`, `scenarioId`                                   | Scenario execution completed                                                                                                                                                                                                                                                                                                                    |
| `scenario_error`                 | `connectorId`, `scenarioId`, `error`                          | Scenario execution failed                                                                                                                                                                                                                                                                                                                       |
| `scenario_node_execute`          | `connectorId`, `scenarioId`, `nodeId`                         | Scenario node executed                                                                                                                                                                                                                                                                                                                          |
| `scenario_state_changed`         | `connectorId`, `scenarioId`, `state`, `nodeId`, `expectation` | The scenario's execution state changed (`idle`, `running`, `waiting`, `paused`, `completed`, `error`, ...); `nodeId` is the current node, `expectation` the condition a parked wait awaits (`type`, `action`, `targetStatus`, ...) or `null`; also `runId`, and `error` on failure. Block on it with `wait_for` (#1090)                         |
| `scenario_wait_changed`          | `connectorId`, `scenarioId`, `kind`                           | An operator extended, retried or continued the wait the scenario is parked on (`kind`: `extend` / `retry` / `continue`; also carries `nodeId` and `runId`) (#240)                                                                                                                                                                               |
| `scenario_run_recorded`          | `connectorId`, `scenarioId`, `runId`                          | A finished run's report was added to the daemon's [run history](../concepts/control-plane.md#scenario-run-history), so a client listing runs can re-list (#388)                                                                                                                                                                                 |
| `timeline_entry`                 | the entry (`seq`, `timestamp`, `kind`, …)                     | An entry was added to the charge point's [operational timeline](../concepts/operational-timeline.md) (#448)                                                                                                                                                                                                                                     |
| `charging_session`               | the whole session (`sessionId`, …)                            | A [charging session](../concepts/charging-sessions.md) was opened, updated or closed and stored; carries the full record (#447)                                                                                                                                                                                                                 |
| `csms_call_received`             | `action`, `messageId`, `payload`                              | The CSMS sent a CALL (any OCPP-J action; a dispatchable SOAP one), announced before it is handled; see [CSMS call events](#csms-call-events) (#396)                                                                                                                                                                                             |
| `csms_call_completed`            | `action`, `messageId`, `outcome`                              | The simulator decided its answer to that CALL: `CallResult`, `CallError` (with `errorCode`) or `NoResponse`; see [CSMS call events](#csms-call-events) (#396)                                                                                                                                                                                   |
| `config_changed`                 | `key`, `value`                                                | A configuration key changed value, whoever wrote it (CSMS `ChangeConfiguration` / `SetVariables`, the operator, a scenario). `value` is the stored value as text (a list comma-separated), `[redacted]` for a write-only key. Station runtime values (constants, the live clock, per-EVSE state) are not configuration and send nothing (#1156) |
| `tariff_cost`                    | `connectorId`, `transactionId`, `change`, `view`              | OCPP 2.x: a tariff text or cost the CSMS sent changed what the station shows (`change`: `tariff`, `runningCost`, `finalCost`, `unknownTransaction`); see [Tariff and cost](../concepts/tariff-and-cost.md)                                                                                                                                      |
| `electrical_limit`               | `connectorId`, `reason`, `externalCapW`, `boundW`, `limits`   | An external electrical limit change moved the connector's effective cap ([Control plane → External electrical limits](../concepts/control-plane.md#external-electrical-limits-931), #931)                                                                                                                                                       |

### CSMS call events

`csms_call_received` and `csms_call_completed` give an orchestrator direct
evidence that a command came through the CSMS, rather than inferring it from
the state change it caused (#396). The operation handlers, scenario hooks and
the OCPP answer are unchanged.

- **Scope.** On OCPP-J (1.6J, 2.0.1, 2.1) every inbound CALL gets exactly one
  pair, whatever the action — an unsupported one completes as
  `CallError` / `NotImplemented`. On SOAP (1.2, 1.5, 1.6S) only a
  **dispatchable** call does: a CS→CP operation of the station's dialect,
  addressed to it. A SOAP request refused before dispatch — an operation the
  dialect does not define (a 1.6-only `TriggerMessage` sent to a 1.5
  station), another charge point's identity, a response instead of a request
  — is answered with a Fault and emits neither event, because announcing it
  would also release a scenario `csmsCallTrigger` waiting on that action
  (#257).
- **Correlation.** `messageId` is the CALL's UniqueId (the WS-Addressing
  `MessageID` on SOAP, which the envelope parser requires). Repeated calls of
  the same action are told apart by it. `action` is the name on the wire: a
  2.x station reports `RequestStartTransaction`, not its 1.6 alias.
- **Order.** `csms_call_received` is emitted as the CALL enters dispatch,
  before any `inboundPolicy`, `responseOverride` or operation handler runs.
  `csms_call_completed` is emitted once the answer is decided, just before it
  is handed to the transport: after the handler's synchronous work and before
  any post-response effect (a `Reset` reboots after it).
- **Answer, not state.** `csms_call_completed` confirms the OCPP answer the
  station chose, never the state transition the call leads to. Watch the
  state events for that. On the default 1.6J path a
  `RemoteStartTransaction` handler starts the transaction itself, so
  `transaction_started` precedes `csms_call_completed`. When a scenario owns
  the remote start (`remoteStartTrigger`), the handler only hands the call to
  the scenario and answers `Accepted`; the transaction starts later, when the
  scenario reaches its `transaction` (`action: "start"`) node, if at all.
- **Outcome.** `CallResult` for a response — including one chosen by a
  `responseOverride`; `CallError` for a CALLERROR (an `inboundPolicy`, a 2.x
  `FormationViolation`, `NotImplemented`, the `InternalError` a handler
  failure answers on 1.6J and 2.x — on 2.x its description is the error
  message, capped at 255 characters (#399)), with `errorCode`; `NoResponse`
  when an `inboundPolicy` of kind `ignore` withholds the answer. On SOAP a Fault answering a dispatched call is a `CallError` whose `errorCode` is the Fault code (`Sender` / `Receiver`).
- **Not delivery.** The outcome is the answer chosen, not proof it reached the
  CSMS: a socket that closes, or a [network-simulation](../concepts/network-simulation.md)
  drop, can still lose it.
- **Redaction.** `payload` is redacted before either channel sees it: a
  `ChangeConfiguration` of `AuthorizationKey` and a 2.x `SetVariables` of
  `BasicAuthPassword` / `AuthorizationKey` carry `[redacted]` as the value;
  a 2.x `SetNetworkProfile` carries `[redacted]` as `vpn.key` and has no
  `apn.apnPassword` / `apn.simPin` / `vpn.password` field, nor a 2.1
  `connectionData.basicAuthPassword` (#401).
  The `Received:` log line of the same OCPP-J frame hides those values too
  ([Log format → Redaction](../concepts/log-format.md#redaction), #400).

```json
{"event":"csms_call_received","data":{"action":"Reset","messageId":"b7e1…","payload":{"type":"Soft"}},"timestamp":"…"}
{"event":"csms_call_completed","data":{"action":"Reset","messageId":"b7e1…","outcome":"CallResult"},"timestamp":"…"}
```

## CLI Options

| Option                                      | Required | Default                                 | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ------------------------------------------- | -------- | --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--cp-id <id>`                              | Yes\*    | -                                       | Charge Point ID                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `--ws-url <url>`                            | Yes\*\*  | -                                       | WebSocket URL of CSMS (or the SOAP `CentralSystemService` URL for SOAP versions, see [OCPP versions & transports](../concepts/ocpp-versions-and-transports.md))                                                                                                                                                                                                                                                                                                                               |
| `--connectors <n>`                          | No       | `1`                                     | Number of connectors                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `--cp-count <n>`                            | No       | `1`                                     | Server mode: bootstrap N charge points instead of one, sharing every option but the id (#295)                                                                                                                                                                                                                                                                                                                                                                                                 |
| `--cp-id-pattern <tpl>`                     | No       | `<cp-id>{n:03}`                         | Id template used with `--cp-count`. `{n}` is the index, `{n:03}` zero-pads it                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `--blueprint <file>`                        | No       | none                                    | Server mode, repeatable: load [blueprints](../concepts/control-plane.md#blueprints) from a JSON file, e.g. a [documented charger preset](../concepts/charger-presets.md); see [Daemon](daemon.md) (#331)                                                                                                                                                                                                                                                                                      |
| `--fleet-template <file>`                   | No       | none                                    | Server mode, repeatable: load [fleet templates](../concepts/fleet-templates.md) from a JSON file; see [Daemon](daemon.md) (#445)                                                                                                                                                                                                                                                                                                                                                              |
| `--bootstrap-concurrency <n>`               | No       | `8`                                     | Server mode: charge points started at once; see [Daemon](daemon.md) (#610)                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `--start-delay <ms>`                        | No       | `0`                                     | Server mode: ms between the scheduled starts of consecutive charge points (#610)                                                                                                                                                                                                                                                                                                                                                                                                              |
| `--start-jitter <ms>`                       | No       | `0`                                     | Server mode: seeded random 0..ms-1 added to each start (#610)                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `--start-seed <n>`                          | No       | `0`                                     | Server mode: seed of `--start-jitter`; refused without it (#610)                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `--label <key=value>`                       | No       | none                                    | Server mode, repeatable: [label](../concepts/control-plane.md#charge-point-labels) every bootstrapped charge point. Split on the first `=`; a bad key or value, a key given twice or more than 32 labels is refused at startup, and so is the flag without `--cp-id`, outside a server mode or beside `--send` / `--stop` / `--events`. A charge point restored from `--state-db` keeps its stored labels, and the startup log says so (#472)                                                 |
| `--ocpp-version <ver>`                      | No       | `OCPP-1.6J`                             | `OCPP-1.6J`, `OCPP-2.0.1`, `OCPP-2.1`, or the SOAP versions `OCPP-1.2`, `OCPP-1.5`, `OCPP-1.6S`, for a directly started or bootstrapped CP                                                                                                                                                                                                                                                                                                                                                    |
| `--soap-callback-url <url>`                 | No       | -                                       | SOAP versions: full callback URL the CSMS reaches the CP on (used verbatim)                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `--soap-public-base-url <url>`              | No       | -                                       | SOAP versions: public base the callback URL is derived from (`<base><soap-path>/<cp-id>/ChargePointService`)                                                                                                                                                                                                                                                                                                                                                                                  |
| `--soap-tunnel <none\|ngrok>`               | No       | `none`                                  | SOAP versions, server mode only: expose the callback endpoint through a tunnel and derive the callback URL from its public origin (see [OCPP versions & transports → Tunnels](../concepts/ocpp-versions-and-transports.md#exposing-the-callback-through-a-tunnel)). Cannot be combined with `--soap-callback-url` / `--soap-public-base-url` — the tunnel is what provides the public base. Every SOAP charge point created without a callback URL (flags, RPC, console) derives one from it. |
| `--ngrok-auth-token <token>`                | No       | -                                       | ngrok authtoken, handed to the agent through its environment (`NGROK_AUTHTOKEN`) — never on its command line, never logged. Without it the agent uses its own config file or an inherited `NGROK_AUTHTOKEN`. Requires `--soap-tunnel ngrok`.                                                                                                                                                                                                                                                  |
| `--ngrok-domain <domain>`                   | No       | -                                       | Reserved ngrok domain to request (`ngrok http --url`). Free-tier URLs change between runs. Requires `--soap-tunnel ngrok`.                                                                                                                                                                                                                                                                                                                                                                    |
| `--ngrok-api-url <url>`                     | No       | -                                       | Attach to an already-running ngrok agent (e.g. a Docker sidecar, `http://ngrok:4040`) instead of spawning one; the https tunnel whose `addr` port is exactly `--soap-tunnel-port` is used; a tunnel to any other port is refused, even when it is the only one. Cannot be combined with the two options above. Requires `--soap-tunnel ngrok`.                                                                                                                                                |
| `--soap-tunnel-port <port>`                 | No       | `0`                                     | Local port of the SOAP-only listener the tunnel forwards to; `0` picks a free one. Required with `--ngrok-api-url` (the running agent forwards to the port it was configured with). Requires `--soap-tunnel ngrok`.                                                                                                                                                                                                                                                                           |
| `--soap-path <path>`                        | No       | `/ocpp/soap`                            | Path prefix of the daemon-hosted SOAP `ChargePointService` endpoint                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `--json`                                    | No       | -                                       | JSON Lines mode                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `--daemon`                                  | No       | -                                       | Server daemon. With no `--http-port`, listens on `http://127.0.0.1:9700`.                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `--http-port <port>`                        | No       | `9700` with bare `--daemon`             | Enable the TCP health / Socket.IO server on this port                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `--http-host <addr>`                        | No       | `127.0.0.1`                             | Bind address for HTTP. Non-loopback binds require web-console Basic Auth or `--unsafe-remote`.                                                                                                                                                                                                                                                                                                                                                                                                |
| `--behavior <file>`                         | No       | -                                       | Load behavior code into the library (every charge point runs all of it unless `--use-behavior` / `behaviors` picks); repeatable. Runs with the process's full authority. A daemon also needs `--allow-behavior-code`. See [Behavior code](#behavior-code---behavior-and-behavior-build).                                                                                                                                                                                                      |
| `--allow-behavior-code`                     | No       | -                                       | A daemon's explicit opt-in to `--behavior`. Refused together with `--unsafe-remote`.                                                                                                                                                                                                                                                                                                                                                                                                          |
| `--use-behavior <id>`                       | No       | all loaded                              | Run only the loaded behavior with this id on the charge points started from `--cp-id`; repeatable. Needs `--behavior` and `--cp-id`. See [Choosing behaviors per charge point](#choosing-behaviors-per-charge-point-and-reloading-them).                                                                                                                                                                                                                                                      |
| `--behavior-params <id>=<json>`             | No       | -                                       | Params for a loaded or built-in `default.*` behavior on the charge points started from `--cp-id`; inline JSON or a JSON file; repeatable. See [Choosing behaviors](#choosing-behaviors-per-charge-point-and-reloading-them).                                                                                                                                                                                                                                                                  |
| `--allow-behavior-reload`                   | No       | -                                       | Daemon only: answer the `behavior.reload` method without watching (it re-reads the `--behavior` files). Without it or `--watch-behaviors` the method is refused. Needs `--behavior`.                                                                                                                                                                                                                                                                                                          |
| `--watch-behaviors`                         | No       | -                                       | Reload a `--behavior` file when it (or a file in its directory) changes; in a daemon `behavior.reload` does the same on demand.                                                                                                                                                                                                                                                                                                                                                               |
| `--unsafe-remote`                           | No       | -                                       | Allow a non-loopback daemon bind without `--web-console-basic-auth-user/pass`. Use only on trusted networks.                                                                                                                                                                                                                                                                                                                                                                                  |
| `--unix-socket <path\|none>`                | No       | deprecated no-op                        | Accepted for launcher compatibility, prints one warning, and is ignored.                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `--web-console [<port>]`                    | No       | -                                       | Serve the bundled browser UI alongside Socket.IO. Without a port, shares `--http-port`; with a port, serves on that listener. Needs a directory with `index.html`: `<repo>/dist` after `bun run build`, the `dist/` a release package ships, a `dist/` beside the binary, or `--web-console-dist`. On failure it names every path it searched.                                                                                                                                                |
| `--web-console-dist <dir>`                  | No       | -                                       | Serve the console from this directory instead of searching. Must contain `index.html`; a wrong path is an error, never a silent fallback. The [desktop app](desktop-app.md#how-the-sidecar-finds-the-web-console) passes its Tauri resource dir here (#319).                                                                                                                                                                                                                                  |
| `--web-console-basic-auth-user <u>`         | No       | -                                       | Basic Auth user for incoming static assets and Socket.IO handshake auth. Pair with `--web-console-basic-auth-pass`. The configured health path is exempt.                                                                                                                                                                                                                                                                                                                                     |
| `--web-console-basic-auth-pass <p>`         | No       | -                                       | Basic Auth password for incoming static assets and Socket.IO handshake auth. Pair with `--web-console-basic-auth-user`.                                                                                                                                                                                                                                                                                                                                                                       |
| `--web-console-basic-auth-role <role>`      | No       | `admin`                                 | What the Basic Auth credential may do (#979): `viewer`, `operator`, `editor` or `admin` (every permission). Socket.IO, MCP and `/metrics` act as it. See [Access control](../concepts/access-control.md#authorization-seam-979).                                                                                                                                                                                                                                                              |
| `--web-console-basic-auth-users-file <f>`   | No       | -                                       | Users of the same gate from a JSON file, each with a role; with or without the pair above. Keeps passwords out of the process list. See [Access control](../concepts/access-control.md#several-users-and-passwords-out-of-the-process-list).                                                                                                                                                                                                                                                  |
| `--http-url <url>`                          | No       | `http://127.0.0.1:9700` in client modes | Client target: TCP HTTP base URL for Socket.IO                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `--send <json>`                             | No       | -                                       | Send a CP-scoped JSON command to a running server                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `--events`                                  | No       | -                                       | Subscribe to daemon events over Socket.IO                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `--all`                                     | No       | -                                       | With `--events`, subscribe to all CP and registry events                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `--stop`                                    | No       | -                                       | Shut down the running server with `server.shutdown`                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `--http-basic-auth-user <u>`                | No       | -                                       | Basic Auth user the client modes (`--send`/`--stop`/`--events`) send as Socket.IO handshake auth to a daemon protected by `--web-console-basic-auth-*`                                                                                                                                                                                                                                                                                                                                        |
| `--http-basic-auth-pass <p>`                | No       | -                                       | Basic Auth password for the client modes (pair with `--http-basic-auth-user`)                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `--basic-auth-user <u>`                     | No       | -                                       | Basic auth username for outgoing CP → CSMS WebSocket                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `--basic-auth-pass <p>`                     | No       | -                                       | Basic auth password for outgoing CP → CSMS WebSocket                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `--header KEY:VALUE`                        | No       | -                                       | Extra header for the outgoing CP → CSMS WebSocket upgrade. Repeatable.                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `--ws-subprotocol <value>`                  | No       | -                                       | Extra subprotocol for the outgoing CP → CSMS WebSocket upgrade. Repeatable.                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `--security-profile <0\|1\|2\|3>`           | No       | `0`                                     | OCPP 1.6 security profile enforcement for the CP → CSMS transport. See [Security profiles](../concepts/security-profiles.md).                                                                                                                                                                                                                                                                                                                                                                 |
| `--authorization-key <hex>`                 | No       | -                                       | `AuthorizationKey` used as the Basic Auth password for profiles 1 and 2                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `--tls-ca <path>`                           | No       | -                                       | PEM CA bundle used to verify the CSMS server certificate                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `--tls-cert <path>`                         | No       | -                                       | PEM client certificate for profile 3 mutual TLS                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `--tls-key <path>`                          | No       | -                                       | PEM client private key for profile 3 mutual TLS; must be mode `0600`                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `--cpo-name <name>`                         | No       | -                                       | CPO name used when generating certificate signing requests                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `--inbound-validation <off\|warn\|enforce>` | No       | `warn`                                  | OCPP 1.6J: what to do with an inbound CALL whose payload breaks the request schema. `warn` logs and traces it and runs the handler; `enforce` answers an OCPP-J 1.6 CALLERROR; `off` skips the check (#593). See [Inbound CALL validation](../concepts/ocpp-versions-and-transports.md#inbound-call-validation-on-ocpp-j-16).                                                                                                                                                                 |
| `--tx-updated-meter-values`                 | No       | on                                      | OCPP 2.x: scheduler samples during a transaction ride `TransactionEvent(Updated, MeterValuePeriodic)` (#347); on by default since #551, so the flag is the explicit form. `--no-tx-updated-meter-values` opts out and sends standalone `MeterValues` again. See [OCPP versions](../concepts/ocpp-versions-and-transports.md#periodic-meter-values-in-a-2x-transaction-347)                                                                                                                    |
| `--insecure-tls-key-perms`                  | No       | -                                       | Allow a `--tls-key` file readable by group/other (local testing only)                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `--vendor <vendor>`                         | No       | `CLI-Vendor`                            | Charge point vendor                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `--model <model>`                           | No       | `CLI-Model`                             | Charge point model                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `--scenario <file>`                         | No       | -                                       | Startup scenario JSON file (server mode). Mutually exclusive with `--scenario-template` / `--scenario-template-file`                                                                                                                                                                                                                                                                                                                                                                          |
| `--scenario-template <id>`                  | No       | -                                       | Built-in scenario template id (server mode) — see [Scenario templates](scenario-templates.md)                                                                                                                                                                                                                                                                                                                                                                                                 |
| `--scenario-template-file <p>`              | No       | -                                       | Path to a cpId-independent template JSON                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `--scenario-connector <list>`               | No       | `1`                                     | `all`, single id (`1`), or list (`1,2,3`)                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `--state-db <path>`                         | No       | _(in-memory)_                           | Persist scenarios, ChangeConfiguration overrides, charging profile state, availability flags, pending transaction messages, registered CPs and logs to a SQLite file. See [State persistence](../concepts/state-persistence.md).                                                                                                                                                                                                                                                              |
| `--log-format <fmt>`                        | No       | `plain`                                 | `plain` writes the legacy `[ts] [LEVEL] [TYPE] message` lines; `json` writes one JSON Lines object per line (same shape as the `logs` table + browser export + `logs.get` RPC). See [Log format](../concepts/log-format.md).                                                                                                                                                                                                                                                                  |
| `--log-level <level>`                       | No       | `debug`                                 | `debug`, `info`, `warn` or `error`: lines below it are dropped from the console and `--log-file`. The `logs` table and `logs.get` keep every entry. See [Log format → Level and file output](../concepts/log-format.md#level-and-file-output).                                                                                                                                                                                                                                                |
| `--log-file <path>`                         | No       | none                                    | Also append the console log lines (the Logger output, including the wire lines) to this file.                                                                                                                                                                                                                                                                                                                                                                                                 |
| `--log-max-size <size>`                     | No       | none                                    | Rotate `--log-file` before it passes this size (`10m`, `512k`, bytes).                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `--log-to-stderr`                           | No       | off                                     | With `--json`: print log lines (wire lines included) on stderr so stdout is pure JSON Lines (#1088)                                                                                                                                                                                                                                                                                                                                                                                           |
| `--log-rotate-daily`                        | No       | off                                     | Rotate `--log-file` when the local date changes.                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `--log-keep <n>`                            | No       | `5`                                     | Rotated files kept (`file.1` … `file.n`).                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `--shutdown-stop-transactions`              | No       | off                                     | On any shutdown (SIGINT / SIGTERM, `server.shutdown`) stop every running transaction and wait for the CSMS to answer before exiting. See [Daemon → Shutdown and restore](daemon.md#shutdown-and-restore).                                                                                                                                                                                                                                                                                     |
| `--shutdown-wait-ms <ms>`                   | No       | `5000`                                  | Longest wait for those answers. A second signal ends the wait. Also the wait of `cp.delete` / `disconnect` with `stopTransactions: true` ([Control plane](../concepts/control-plane.md#stopping-transactions-on-close)), which needs no `--shutdown-stop-transactions`.                                                                                                                                                                                                                       |
| `--log-max-lines-per-cp <n>`                | No       | `10000`                                 | Newest log lines of a charge point kept in memory; 0 = no limit ([Retention](../concepts/log-format.md#retention)).                                                                                                                                                                                                                                                                                                                                                                           |
| `--log-max-lines <n>`                       | No       | `1000000`                               | The same for all charge points together: over it, the one with the most lines loses its oldest.                                                                                                                                                                                                                                                                                                                                                                                               |
| `--log-db-max-rows-per-cp <n>`              | No       | `10000`                                 | Per-charge-point cap of persisted log rows in `--state-db` (the latest rows are kept; the trim runs about every 500 inserted rows, so a station can briefly hold 10% more). A whole number; 0 or anything below 100 is raised to 100, since persistence is never switched off. Also `OCPP_CP_LOG_DB_MAX_ROWS_PER_CP`; the flag wins. Rejected: negative or fractional values. About 200 bytes a row ([Log format](../concepts/log-format.md#retention)).                                      |
| `--rpc-rate-limit <n>`                      | No       | `100`                                   | Control-plane calls per second one Socket.IO connection may make (token bucket, burst `n`); see [Control plane](../concepts/control-plane.md). A whole number, 1 or more.                                                                                                                                                                                                                                                                                                                     |
| `--no-connect-restored`                     | No       | off                                     | Restore the charge points of `--state-db` without dialling them; connect with `connect` / `cp.bulk`.                                                                                                                                                                                                                                                                                                                                                                                          |
| `--cp-bulk-wait-ms <ms>`                    | No       | `10000`                                 | Per-charge-point wait of `cp.bulk`, `cp.scenario.run` and `cp.network_sim.save` ([Control plane](../concepts/control-plane.md#charge-point-labels)).                                                                                                                                                                                                                                                                                                                                          |
| `--time-scale <N>`                          | No       | `1`                                     | Run every charge point's clock N times faster than the wall clock (0 < N <= 10000; process-wide, not persisted): a 5-minute scenario takes 5 / N minutes. See [Time scale](#time-scale).                                                                                                                                                                                                                                                                                                      |
| `--time-mode stepped`                       | No       | `real`                                  | The clock moves only on the control-plane call `clock.advance` (daemon only; not with `--time-scale`); `--time-origin` is its start. See [Stepped clock](../concepts/simulated-time.md#stepped-clock).                                                                                                                                                                                                                                                                                        |
| `--time-origin <ISO>`                       | No       | the wall time of the start              | Start the shared process clock at this instant (ISO 8601 with a zone); alone it runs at scale 1. Process-wide, not persisted. See [Time scale](#time-scale) and [Simulated time](../concepts/simulated-time.md).                                                                                                                                                                                                                                                                              |
| `--trace-output <path>`                     | No       | -                                       | Append each OCPP-J (WebSocket) wire message as a JSONL trace record ([Trace format](../concepts/trace-format.md)) in REPL, JSON, and daemon modes; SOAP transport is not captured yet.                                                                                                                                                                                                                                                                                                        |
| `--health-path <path>`                      | No       | `/v1/healthz`                           | Absolute path for the unauthenticated health-check JSON. The browser UI build must use matching `VITE_HEALTH_PATH` when this changes.                                                                                                                                                                                                                                                                                                                                                         |
| `--metrics`                                 | No       | off                                     | Server mode: serve `GET /metrics` (Prometheus text exposition). See [Daemon → Metrics](daemon.md#metrics)                                                                                                                                                                                                                                                                                                                                                                                     |
| `--metrics-no-auth`                         | No       | off                                     | Implies `--metrics` and serves it outside the Basic Auth gate. Trusted networks only                                                                                                                                                                                                                                                                                                                                                                                                          |
| `--watch`                                   | No       | off                                     | Server mode: re-read the idTag and scenario files this daemon loaded when they change on disk, debounced. **Refused outside a server mode** rather than silently ignored, like `--cp-count`. See [Daemon → File hot-reload](daemon.md#file-hot-reload) (#314)                                                                                                                                                                                                                                 |
| `--cors-origin <origin>`                    | No       | loopback: local; remote: same-origin    | Restrict browser Origins. Repeatable. Pass literal `"*"` to opt into open CORS. See [Access control](../concepts/access-control.md).                                                                                                                                                                                                                                                                                                                                                          |
| `--trust-forwarded-headers`                 | No       | -                                       | With same-origin CORS, also accept the public origin reported by `X-Forwarded-Proto` / `X-Forwarded-Host`. Use only behind a trusted reverse proxy.                                                                                                                                                                                                                                                                                                                                           |
| `--trusted-proxy <ip\|cidr>`                | No       | none                                    | Repeatable. Believe `X-Forwarded-*` / `Forwarded` only from peers in these IPs / CIDRs, and treat the `X-Forwarded-For` chain behind them as the client address; a request whose `Forwarded` and `X-Forwarded-*` disagree gets `400`. Implies the header trust of `--trust-forwarded-headers` for those peers. See [Access control → Hardening](../concepts/access-control.md#hardening-for-shared-environments).                                                                             |
| `--allowed-host <name>`                     | No       | none                                    | Repeatable. Answer only to these `Host` names (plus IP literals and `localhost`); other names get `403`. Against DNS rebinding. See [Access control → Hardening](../concepts/access-control.md#hardening-for-shared-environments).                                                                                                                                                                                                                                                            |
| `--require-tls`                             | No       | off                                     | Refuse (`403`) a non-loopback client that did not arrive over TLS, as a `--trusted-proxy` reports it. Needs `--trusted-proxy` on a non-loopback bind; behind a same-host proxy on a loopback bind pass `--trusted-proxy 127.0.0.1` too (a startup warning says so). A request from a trusted proxy must report `https`, even from loopback; the health path is exempt.                                                                                                                        |
| `--rate-limit-per-ip <n>`                   | No       | `0` (off)                               | Requests per second one client IP may make (token bucket, burst `n`); excess gets `429` with `Retry-After`. The health path is exempt.                                                                                                                                                                                                                                                                                                                                                        |
| `--rate-limit-max-ips <n>`                  | No       | `10000`                                 | Client IPs the rate limiter tracks at once; the least recently seen is dropped past it.                                                                                                                                                                                                                                                                                                                                                                                                       |
| `--oed-base-url <url\|none>`                | No       | `OED_BASE_URL`, else public             | Server mode: the [Open EV Directory](open-ev-directory.md) API the console imports [vehicle profiles](../concepts/vehicle-profiles.md) through (#458). Default `https://evdb.juherr.dev`, called only on import. `none` turns import off (`vehicle_catalog.*` answers `unavailable`). Anything else not http(s) is exit 1, a malformed `OED_BASE_URL` too.                                                                                                                                    |
| `--oed-api-key-file <path>`                 | No       | `OED_API_KEY_FILE`, else `OED_API_KEY`  | Server mode: file holding your personal Open EV Directory API key (e.g. a Docker secret); optional, the catalog is anonymous too. An unreadable or empty file is exit 1. No flag takes the key itself (a command line shows in `ps`); a key with import off only warns.                                                                                                                                                                                                                       |
| `--reservation-authorize-id-tag`            | No       | off                                     | OCPP 1.6: authorize the `idTag` of a ReserveNow (local rules, then Authorize.req) before accepting it; a tag that is not `Accepted` answers `Rejected`. The station's own checks run first (#595). See [Default behaviors](default-behaviors.md).                                                                                                                                                                                                                                             |
| `--meter-value-decimal-separator <.\|,>`    | No       | `.`                                     | OCPP 1.6 (JSON and SOAP): decimal separator of every `SampledValue.value` sent (`"112,5"` with `,`, #1133). Exits 1 with `,` on any other `--ocpp-version`. See [Meter realism](../concepts/meter-realism.md#wire-quirks-1133-1134).                                                                                                                                                                                                                                                          |
| `--empty-meter-values`                      | No       | off                                     | Negative testing: the periodic and clock-aligned samples of a running transaction go out with an empty `sampledValue` list (non-conformant; on 2.x the outbound schema warning is logged, #1134). Exits 1 on `OCPP-1.2` / `OCPP-1.5`, whose MeterValues has no `sampledValue` list. See [Meter realism](../concepts/meter-realism.md#wire-quirks-1133-1134).                                                                                                                                  |
| `--boot-on-reconnect <spec\|always\|never>` | No       | `spec`                                  | When an automatic reconnect sends a BootNotification (OCPP-J 1.6 and 2.0.1 §5.4): `spec` not while the boot data, URL and identity are unchanged and the last boot was Accepted, `always` at every connect (what 1.6 did before), `never` never (breaks the spec). See [OCPP versions and transports](../concepts/ocpp-versions-and-transports.md#reconnect-without-bootnotification-702).                                                                                                    |
| `--reconnect-max-attempts <n>`              | No       | `-1`                                    | Reconnect attempts after a connection loss before giving up (`-1` unlimited, `0` never). See [Reconnect policy](../concepts/ocpp-versions-and-transports.md#reconnect-policy-and-retrybackoff-609).                                                                                                                                                                                                                                                                                           |
| `--no-reconnect`                            | No       | off                                     | Never reconnect after a connection loss; the same as `--reconnect-max-attempts 0` (#1089).                                                                                                                                                                                                                                                                                                                                                                                                    |
| `--reconnect-mode <m>`                      | No       | `exponential`                           | `exponential` or `fixed`. OCPP 2.x follows `OCPPCommCtrlr.RetryBackOff*` instead of the base delay and the jitter.                                                                                                                                                                                                                                                                                                                                                                            |
| `--reconnect-base-delay-ms <ms>`            | No       | `1000`                                  | Wait before the first reconnect attempt.                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `--reconnect-max-delay-ms <ms>`             | No       | `30000`                                 | Cap of the exponential wait; at least the base delay.                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `--reconnect-jitter-ms <ms>`                | No       | `0`                                     | Random extra wait in `[0, ms]` from a stream seeded by the CP id.                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `--ws-handshake-timeout-ms <ms>`            | No       | off                                     | Close a connection attempt that has not opened within `<ms>`; the reconnect policy then applies. Every runtime. See [WebSocket client options](../concepts/ocpp-versions-and-transports.md#websocket-client-options-611).                                                                                                                                                                                                                                                                     |
| `--ws-no-compression`                       | No       | off                                     | Do not offer `permessage-deflate`. Bun and Node.                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `--ws-max-payload <bytes>`                  | No       | off                                     | Largest incoming message. Node only: under Bun the start is refused.                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `--ws-proxy <url>`                          | No       | off                                     | `http(s)://` proxy for the upgrade (`CONNECT`). Bun only.                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `--ws-local-address <ip>`                   | No       | off                                     | Local address to bind. Node only: under Bun the start is refused.                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `--ws-offer-subprotocol <name>`             | No       | the OCPP version's                      | Offer exactly this `Sec-WebSocket-Protocol` instead of the default, as given (case variants, unknown names); repeat to offer several. `--ws-subprotocol` adds one to the default (#1092)                                                                                                                                                                                                                                                                                                      |
| `--ws-no-subprotocol`                       | No       | off                                     | Offer no subprotocol at all (#1092)                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `--ws-path-suffix <s>`                      | No       | -                                       | Append `<s>` to the URL after the charge point id, as given: `/`, `/extra`, `?token=x` (#1092)                                                                                                                                                                                                                                                                                                                                                                                                |
| `--ws-cp-id-raw`                            | No       | off                                     | Put the charge point id in the path as given instead of percent-encoding it (#1092)                                                                                                                                                                                                                                                                                                                                                                                                           |
| `--ws-ping-interval <s>`                    | No       | `0`                                     | Send a WebSocket ping every `<s>` seconds; sets the OCPP key `WebSocketPingInterval`, which ChangeConfiguration changes later (#1093)                                                                                                                                                                                                                                                                                                                                                         |
| `--boot-retry-limit <n>`                    | No       | `-1`                                    | Automatic BootNotification re-sends after `Rejected` before stopping (`-1` unlimited).                                                                                                                                                                                                                                                                                                                                                                                                        |
| `-h`, `--help`                              | No       | -                                       | Print the usage text on stderr and exit 0.                                                                                                                                                                                                                                                                                                                                                                                                                                                    |

\* `--cp-id` is **optional** in server mode (no bootstrap CP). Required for
REPL/JSON and for `--send`/`--events` without `--all`.

\*\* `--ws-url` is required for REPL/JSON, and only when bootstrapping a CP in
server mode. CPs created later via Socket.IO `cp.create` supply their own
`wsUrl` in the RPC params.

Environment variables (server mode, #458): `OED_BASE_URL` (used when
`--oed-base-url` is absent), `OED_API_KEY_FILE` and `OED_API_KEY`. The key
comes from `--oed-api-key-file`, else `OED_API_KEY_FILE`, else `OED_API_KEY`;
the rules and failure cases are in
[Open EV Directory → Configuration](open-ev-directory.md#configuration).

Environment variables (every mode, [#794](https://github.com/shiv3/ocpp-cp-simulator/issues/794)): `OCPP_SIM_ERROR_REPORTER` turns on
opt-in error reporting and selects the adapter, a built-in name (`sentry`) or
a module specifier exporting `createErrorReporter`. The Sentry adapter also
needs `SENTRY_DSN` (`SENTRY_ENVIRONMENT` names the environment). Unset,
nothing is sent and no adapter is loaded; see
[Error reporting](../concepts/error-reporting.md).
