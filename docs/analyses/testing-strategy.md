---
title: Testing strategy
type: analysis
summary: Which test runner / harness covers what — the blocking tsc type-check, Vitest for jsdom + unit, Bun test for runtime-bound code, gocpp e2e for multi-version wire output, steve-verify for certification templates, Testcontainers for the external control-plane contract — and how coverage is merged.
sources:
  - package.json (test and typecheck scripts)
  - .github/workflows/ci.yml
  - .tool-versions
  - scripts/bun-test-shard.sh
  - scripts/bun-test-shards.ts
  - codecov.yml
  - e2e/README.md
  - scripts/steve-verify/README.md
  - examples/testcontainers-java/README.md
  - packages/core/src/test/goldenWire/
  - packages/core/src/test/equivalence/
  - scripts/compare-engines.ts
related:
  - ../entities/desktop-app.md
  - ../sources/e2e-readme.md
  - ../sources/steve-verify-readme.md
  - ../sources/testcontainers-java-readme.md
  - ../entities/csms-peers.md
  - ../concepts/charger-engine.md
  - charger-engine-migration.md
  - ../entities/docker-image.md
updated: 2026-12-27
---

# Testing strategy

## Type-checking

`bun run typecheck` (`tsc -b`) checks every project the root `tsconfig.json`
references: one composite project per workspace package and app
(`packages/*/tsconfig.json`, `apps/*/tsconfig.json`, all extending
`tsconfig.base.json`), `vite.config.ts` and `scripts/bench`. The packages
compile under `bun-types` without the DOM lib; `apps/web` adds the DOM lib and
JSX, and `apps/cli` adds the DOM lib for one test that reads `fetch().json()`
as `any`. (`--noEmit` is not an option: project references need the referenced
projects to emit declarations, which land in `node_modules/.tmp/out`.) It is a **blocking** CI step and
runs in the `pre-push` hook. Neither Vite nor Bun type-checks — both strip the
types and run — so before this gate the code base had drifted to ~380 errors,
several of them real bugs (#374).

Test files are type-checked too, by the project of the package they live in.
`tsc -b` also requires every file a project imports to be in that project's
`include` (JSON next to the sources included): the one test that crosses a
package boundary on the allow-list in `scripts/check-package-boundaries.ts`,
`packages/core/src/cp/infrastructure/transport/__tests__/OCPPMessageHandler.settlement.test.ts`,
is excluded from `packages/core` and listed by `apps/cli/tsconfig.json`, which
is why that project's `rootDir` is the repository root.

## Vitest vs. Bun test

- **Vitest** (`bun run test:vitest`, `*.test.ts(x)`) is the default: jsdom
  UI/DOM tests, plain unit tests, and anything that runs fine in a
  browser-safe environment.
- **Bun test** (`bun run test:bun`, `*.bun.test.ts`) is for behavior that
  needs the real Bun runtime: the CLI entry point, the Bun HTTP/socket
  server, `bun:sqlite`, and subprocess-spawning integration tests.
- **Bench slow path** (`bun run test:bench-slow`) is one Bun file named to
  match _neither_ filter, `scripts/bench/fleetBench.slowpath.test-bun.ts`
  (#330, #523): it drives the real benchmark against a deliberately slow mock
  CSMS and a slow control-plane relay, costs about 56s by construction, and so runs only in its own CI job
  (`bench-slow`) instead of lengthening `test:bun`. A new file meant to stay
  out of `test:bun` must avoid the `bun.test` substring and Vitest's
  `*.test.ts` pattern alike; `bun test` still runs it when given its path
  with a leading `./` or `/` — a bare path is taken as a name filter, and
  this name matches none of Bun's test-file patterns.

In CI each suite runs once, with coverage, in its own job: `vitest` runs
`bun run test:coverage` and then `test:bun:cli`, and `bun` runs the `test:bun`
files in four fixed shards (`scripts/bun-test-shard.sh`: tracked
`*.bun.test.ts(x)` files, dealt by run time, slowest first, each to the
lightest shard; `scripts/bun-test-weights.json` lists the files of 10 s or
more as read from a CI run, every other file counts 1 s, and each file is in
exactly one shard). Static checks and the
packaging smokes stay in `test`. Every job has a timeout, and a new push to a
pull request cancels the run for the previous push.

A pull request whose base is not `main` (a stacked one) runs only `test`,
`vitest` and the `bun` shards, without coverage. `cli-runtimes`, `k6-export`,
`docker-build`, `bench-slow` and coverage run for pull requests to `main` and
for pushes to `main` and `integ/**`.

`test`, `test:bun`, `test:coverage:bun` and the shard script run `bun test
--isolate`, so each file gets a fresh global and module registry and cannot
inherit the in-process state an earlier file left behind (#803). The isolation
stops there: files share one process, so files on disk, bound ports, child
processes and other external state carry over, and each test must still clean
up what it creates. Without it, on Bun 1.4.x,
every test ending on a rejected `expect(...).rejects` that runs after
`goldenWire.bun.test.ts` (340 `test.concurrent` cases) in the same process
stalls the event loop for seconds: `E11 1.6 GetConfiguration` in
`engineLifecycle.bun.test.ts` took 23–41 s against a 5 s timeout. The same
test takes 63 ms on Bun 1.3.13 and 1.5 ms with `--isolate`. The full suite
was not slower with `--isolate` (346 s against 363 s). The
mechanism inside Bun is not established: the same cases run outside
`bun:test` leave no such stall. It may be oven-sh/bun#33261, whose async
matchers return real promises since oven-sh/bun#44833; the pair has not been
re-run on a release carrying that change (#1038). The CI shards hid it,
because those two files land in different shards. `test:bun:cli`
deliberately runs **without** `--isolate` (see below).

The Bun version comes from `.tool-versions` (`bun 1.5.0`). `oven-sh/setup-bun`
reads it in every workflow through `bun-version-file`, so CI and the release
builds use the same Bun. Locally, `bun` is 1.5.0 only when a version manager
that reads `.tool-versions` (mise, asdf) is active; otherwise install 1.5.0
and check `bun --version` before comparing a local run with CI. The Docker
image follows the same pin: the `Dockerfile` builds on
`oven/bun:${BUN_VERSION}-alpine`, the workflows that build it pass
`BUN_VERSION` read from `.tool-versions`, and the `ARG` default is a copy
that `scripts/__tests__/bunVersionPin.bun.test.ts` keeps equal to it (see
[Docker image](../entities/docker-image.md)). Before #803 CI pinned
1.3.14 in `.bun-version`, which mise ignores, and the release workflows built
with `latest`. 1.5.0 is pinned (#1038); 1.4.3 was pinned until then because on 1.4.4 seven WebSocket tests
that pass on 1.4.3 failed on 1.4.4, also when their files run alone (#833).

- `handshakeRefusal`: an upgrade refused with 401, 404 or 302 closed with
  `1002` and the reason `Expected 101 status code` on 1.4.3. On 1.4.4 the
  status is in the `error` event's message and the close is `1006` with an
  empty reason.
- `tlsSecurityProfiles`: `wss://` to a self-signed server or to a plain-HTTP
  port closed with `1015` on 1.4.3 and `1006` on 1.4.4.
- Both are an intentional Bun change (oven-sh/bun#45223: failure details
  moved from the close event to the `ErrorEvent`), not a regression to report
  upstream. The transport now reads the cause of a failed attempt from the
  error event on both versions (#1033, #1034), and these two files pass on
  1.4.4. `repro/bun-1.4.x/ws-failure-causes.ts` prints what each cause
  carries on a given Bun.
- `v201LocalAuthList` still fails on 1.4.4: Bun closes a valid connection with
  `1002 Received new message inside a fragmented message`.
  That is oven-sh/bun#45805, reported passing on canary after
  oven-sh/bun#44833; the general fix oven-sh/bun#46093 was still open on
  2026-11-15.

Re-run those three files, and the golden-wire pair above without
`--isolate`, before raising the pin (#1038).

Coverage (`bun run test:coverage` / `test:coverage:bun`, uploaded to Codecov
in CI) merges both reports — `coverage/lcov.info` (Vitest) and
`coverage/bun/lcov.info` (Bun) — so the **line** coverage of code exercised
only by Bun tests no longer shows as uncovered. Two limitations to keep in
mind: Bun's lcov reports line coverage only (no branch or per-function data,
unlike Vitest's v8 report), and Bun tests that spawn a subprocess (e.g. the
CLI-entry integration tests) only cover the parent process, so the child's
lines are not attributed. The merged figure is therefore a floor for
Bun-only-covered code, not a fully-representative number.

## Where the two runners overlap

The split above is enforced by **filename only** — `vite.config.ts` excludes
`**/*.bun.test.ts` from Vitest, and `test:bun` passes `bun.test` to `bun test`
as a path filter. Nothing stops a developer from typing the obvious command,
`bun test apps/cli/src/__tests__`, which runs _every_ file in that directory in one
Bun process regardless of its name. On a clean tree that command failed
(#339) and neither gate saw it, because neither gate runs it.

Three distinct defects were stacked behind it, each masked by the one before:

- `client.remote.test.ts` used `vi.hoisted()`. Bun aliases the `vitest`
  module to `bun:test`, and Bun's `vi` implements only `fn`, `mock`, `spyOn`,
  `restoreAllMocks` / `resetAllMocks` / `clearAllMocks` and the fake-timer
  helpers — **no `hoisted`, `doMock`, `importActual`, `stubEnv` or
  `resetModules`**. The file therefore died at module load under Bun.
- With that fixed, real cross-file leakage appeared. Without `--isolate`, Bun
  keeps **one module registry for the whole run**, so `vi.mock()` (Bun's `mock.module`) stays in
  force for every file that runs after the one that called it. The
  `RemoteChargePointService` mock installed by `client.remote.test.ts` was
  still installed when `client.socket.test.ts` ran next, so the file that
  exists to drive the _real_ service against a live socket.io server got the
  mock instead and asserted on a handshake that never happened. Vitest gives
  each file its own registry, which is why the same pair is green there.
- With _that_ fixed the directory run reported `127 pass, 0 fail` and still
  **exited 1**. `process.exitCode` is process-global and the CLI entry points
  under test write to it; the test restored it by assigning `undefined`, which
  Node treats as "clear" but **Bun ignores outright**, so the `1` set by the
  `--send` failure case survived to the end of the run. A green suite with a
  red exit code is the worst of the three: CI would have failed with nothing
  in the log to point at.

`bun run test:bun:cli` (`bun test apps/cli/src/__tests__`) now runs in CI, so the
overlap is checked on every pull request. It runs without `--isolate`, unlike
`test:bun`: the shared registry is what lets it catch these leaks, and running
the directory the way a developer types it is the point. The rules that follow from it, for
anything added to that directory:

- use only the `vi` API listed above — the intersection of the two runners;
- restore process-global state with a **concrete** value, never `undefined`:
  `process.exitCode = undefined` is a no-op under Bun. Success cases here
  assert `exitCode: 0` rather than `exitCode: undefined` for the same reason —
  `0` means the same thing in both runners and does not depend on what an
  earlier test, or an earlier file, left behind;
- if a file calls `vi.mock()`, it must **undo it in an `afterAll`**
  (capture the real export before the mock and re-register it via
  `mock.module` from `bun:test`, guarded on the `Bun` global so Vitest skips
  it). Bun has no per-file teardown for module mocks; `mock.restore()`
  restores `spyOn` spies, not modules;
- do not import the module under test statically alongside a `vi.mock()` of
  one of its dependencies. Vitest hoists `vi.mock` above the file's imports,
  so the factory runs before any module-scope state it closes over exists
  (`ReferenceError: Cannot access '…' before initialization`) — the reason
  `vi.hoisted` was reached for. A top-level `await import("…")` placed after
  the `vi.mock` call is correct in both runners: Vitest calls the factory
  lazily on first import of the mocked module, and Bun does not hoist at all.

The cost is that the 7 non-`bun.test.ts` files in that directory are executed
twice — once by Vitest (which is where their coverage and JUnit results come
from) and once by Bun — for about 11 s. Renaming them to `*.bun.test.ts` was
rejected for exactly that reason: it would move them off Vitest's coverage
report and out of the JUnit upload. The alternative guard considered and
rejected was a test asserting that every file in the directory is picked up
by some gate; it passes on today's tree (Vitest's include-minus-exclude
already covers all 7) and so would not have caught either defect.

## Layers beyond unit tests

| Layer                                                                                        | Runs in CI? | What it proves                                                                                                                                                                            |
| -------------------------------------------------------------------------------------------- | ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Vitest / Bun test (above)                                                                    | yes         | Units, UI, CLI entry, socket server, `bun:sqlite`, protocol schemas, scenario schema conformance of every shipped JSON                                                                    |
| [gocpp e2e](../sources/e2e-readme.md) (`bun run test:e2e`)                                   | weekly      | Real WebSocket CP ↔ independent Go CSMS across OCPP 1.6 / 2.0.1 / 2.1; `all-cases.json` under every version; 1.6 charging profiles (#323); Pending / authorization / offline paths (#623) |
| [steve-verify](../sources/steve-verify-readme.md)                                            | no (local)  | All 47 `cert16-*` templates against a real SteVe, CSMS-side actions driven over SteVe's REST API, uniqueId-correlated assertions                                                          |
| [Testcontainers (Java)](../sources/testcontainers-java-readme.md)                            | no (proto)  | A CSMS project can embed the Docker image and assert a scenario verdict; the same RPC sequence is guarded in CI by `harnessScenarioVerdict.bun.test.ts`                                   |
| Scenario assertions ([Scenario format](../concepts/scenario-format.md#assertions--verdicts)) | at run time | Declarative pass/fail over the OCPP transcript of any scenario run, with conformance vs compatibility axes                                                                                |

How far scenarios reach into the OCA Charging Station test cases (424 for OCPP 2.0.1) is counted in
[OCPP scenario coverage](ocpp-scenario-coverage.md).

The `analyze` test matrix (`apps/cli/src/analyze/__tests__/`) is the gate that
must be re-verified whenever the pinned DebugKit version changes
([OCPP DebugKit](../entities/ocpp-debugkit.md)).

## Golden wire test

`packages/core/src/test/goldenWire/` is the regression oracle of the
[charger engine](../concepts/charger-engine.md) work (rule 4: with nothing configured, the bytes on the wire and
their order do not change). `goldenWire.bun.test.ts` drives real `ChargePoint` instances against an
in-process fake CSMS (`FakeCsms.ts`, `Bun.serve`) on OCPP 1.6 and 2.0.1, records every OCPP-J frame
in both directions in arrival order, normalizes it, and compares it with a committed fixture under
`goldenWire/fixtures/` (one `.jsonl` file per case, one frame per line).

- **What normalization hides** (`normalize.ts`), exhaustively; everything else is compared byte for byte
  (key order, numbers, strings, the order of frames):
  - message ids become `id-N` by first appearance, so _which_ frame answers which survives but the value
    and its form (UUID or not) do not;
  - UUID-shaped strings become `<uuid-N>` by first appearance;
  - every ISO-8601 timestamp becomes `<ts>`: its value, its millisecond part and its zone are hidden;
  - `127.0.0.1:<port>` replaces the port of the fake CSMS (and the per-server token in its path), and a
    generated CSR becomes `<csr>`;
  - the text of an uncaught JavaScript error in a CALLERROR (`TypeError: ...`) becomes
    `<javascript error>`: it names local variables of the implementation, only the code is contract;
  - **timing**: no frame carries a time, so delays between frames are not compared. Where the pace is the
    behavior (boot retry, heartbeat period, reconnect, a future firmware date), the case itself bounds it
    (a wait with a timeout, or a probe frame sent between two steps of a train).
  - **Strict cases** (`strict: true`, five of them) hide less: a CP timestamp becomes its distance in
    whole seconds from the first CP timestamp plus its digit-masked shape
    (`<ts+2s 9999-99-99T99:99:99.999Z>`), so a wrong stop time or a lost millisecond part shows, and a
    message id that is not UUID-shaped is marked `(raw)`. The fixtures of the first set are not strict.
- **Frames the fake CSMS cannot parse** (not JSON, not an array, an unknown message type) are recorded as
  `raw` frames, not dropped, so a station that emits one fails the case.
- **Isolation and deadlines**: each fake CSMS (and the rig's upload sink) listens on `127.0.0.1`, the
  address the station dials, never on the wildcard address: on macOS a socket another process binds to
  `127.0.0.1` on the same port would otherwise take every connection, and the station would be refused
  (`Expected 101 status code`) until the case timed out (#848, #874; `LOOPBACK` in
  `packages/core/src/test/bunServe.ts`, pinned by `FakeCsms.loopback.bun.test.ts`). A per-server token in
  the URL path keeps a station left over from an earlier case out. `Rig.create({ deadlineMs })` gives the
  whole case one budget, boot included, under the test timeout; a boot or reconnect wait that runs out
  reports the frames seen and the station's socket events (refusals, scheduled reconnects).
- **Cases**: three sets, 335 in all (103 scripted + 54 templates + 178 regression = 335 fixtures; the suite
  reports 338 tests, the 335 cases plus 3 harness checks). `cases.ts` holds 103 scripted cases over both versions (the first sections live in `goldenWire/cases/{boot,transactions,reset,firmware}.ts` with the shared helpers in `cases/helpers.ts`; `cases.ts` concatenates them in the original order) (boot
  including Pending and Rejected, status walk, authorize, local and remote start / stop, meter values, EV
  disconnect, reset, `UpdateFirmware` including `SimulatedFirmwareUpdateFailure`, `SignedUpdateFirmware`,
  `GetDiagnostics` / `GetLog`, `ChangeAvailability` including `Scheduled`, reservations, unlock,
  `TriggerMessage`, `inboundPolicy`, `responseOverride`, configuration / variables, data transfer, local
  list, smart charging, disconnect and reconnect, transactions stopped offline). `scenarioCases.ts` runs
  the 54 built-in scenario templates on OCPP 1.6 with the fake CSMS playing the operator the
  [scenario README](../../packages/core/src/utils/scenarios/README.md) describes.
  `regressionCases.ts` (the cases live in `regressionCases/*.ts`) holds 178 more: 175 **recorded on ca01d302 (the commit before the charger engine),
  never on the branch**, and 3 `Reset` `OnIdle` cases recorded on `c099aac9` (#635) (a fixture that a later commit of main changes is re-recorded on a worktree at
  that commit, still never on the branch; five were after #635),
  after a review found 29 of 63 mutants of the engine survived the first set
  (no retry after CALLERROR, an offline queue flushed in the wrong order, follow-ups of a close, policy
  versus override, a TxProfile surviving its transaction, a whole-station `ChangeAvailability` during a
  transaction, `AuthorizeRemoteTxRequests`, a reservation not consumed, `ConnectionTimeOut`, the stop
  time, `GetLog` and firmware across a disconnect, ...). Those cases are the regression oracle: a case
  that fails on the branch is a regression to fix, not a fixture to record again.
- **Harness checks** (they fail when the oracle itself shrinks): a fixture file without a case fails
  (`every fixture belongs to a case`); the set of built-in template ids is pinned in `scenarioCases.ts`
  (`PINNED_TEMPLATE_IDS`), so removing a template cannot silently shrink the scenario set; the fake CSMS
  only accepts upgrades on its own URL token, so a station left over from an earlier case cannot add
  frames to another case; the path of the upgrade request is checked by the `connection-handshake` case.
- **Not unattended**: five templates cannot run to their `End` node without a person or a
  stop, because an Auto MeterValue node blocks for minutes or a loop never ends
  (`status-triggered-actions`, `full-charging-cycle`, `essential-cp-behavior`, `smart-charging`,
  `multi-status-monitor`). They are recorded for a fixed window and then stopped; `NOT_UNATTENDED` in
  `scenarioCases.ts` gives the reason for each.
- **Determinism**: the driver never decides the order of frames. It waits for a named frame and then for
  traffic to go quiet (`FakeCsms.settle`). The fake CSMS sends a scenario's call 700 ms after the wait
  starts so it stays clear of the 5 s meter ticks.
- **Fixtures are never regenerated to get green.** A missing fixture is written only with
  `GOLDEN_RECORD=1`, an existing one never; a changed transcript is a failure to explain.
  `GOLDEN_PRINT=<name part>` prints transcripts while developing a case.

## Inbound call handling

The shared inbound path is covered at three levels: `CallExchange.test.ts` (single answer, a settlement
on every drop path, stale generation, abandon on disconnect, no microtask between the answer and the
write), `InboundCallGate.test.ts` (order of policy, override and registry; 2.x spellings) and
`ResponseEffectQueue.onDropped.test.ts` under `packages/core/src/cp/infrastructure/transport/`, plus
`OCPPMessageHandler.exchange.test.ts` for the 1.6 handler end to end. The 2.x synchronous CALLRESULT
(#456) stays pinned by `OCPPMessageHandlerV201.asyncDispatch.test.ts`, and the bytes by the
[golden wire test](#golden-wire-test).

## Virtual-time determinism (V1)

`packages/core/src/cp/shared/__tests__/virtualTime.determinism.bun.test.ts` is the Bun check that
async behavior on a `VirtualClock` replays: 1,000 simulated chargers run twice with one seed (same
effect hash), once with another (different hash), with a control on unseeded streams and a pinned
hash for a small fleet. The result and its limits are in the
[Charger engine](../concepts/charger-engine.md#determinism). The same fleet (`virtualFleet.ts`) runs in real Chromium
through `scripts/verify/browser/run.ts` (Playwright is not a dependency; the script says how to supply it) and must hash
identically to Bun; the k6 export is run for real with a pinned k6 binary against `scripts/verify/fakeCsms16.ts` in CI
(`scripts/verify/k6/smoke.ts`, the `k6-export` job, #1126). The browser run is a manual verification, not part of
`bun run test`: [Verification results](charger-engine-migration.md#verification-results).

## Behavior tests

`runBehavior()` (`packages/core/src/test/behavior/runBehavior.ts`, Bun only) builds a real `ChargePoint`
on a `VirtualClock` with a seed, wired to the fake CSMS of the golden wire test, loads behaviors with
`cp.loadBehavior()` and offers `advance(ms)`, `call()`, `callsOf()` and `effectHash()`. `advance` moves
virtual time, then waits for the traffic that follows to go quiet. By default the station and the fake CSMS
talk over an in-memory socket (`goldenWire/memoryTransport.ts`, installed in place of `globalThis.WebSocket`
for the fake CSMS's address only): no port, no real time, only event-loop turns, so one `advance(6 * 3_600_000)`
over a behavior that waits for every answer works (`memoryTransport.bun.test.ts`). `transport: "socket"`
keeps a real loopback WebSocket, with its short real-time wait, for tests of the transport itself; both give
the same frames. A delay is therefore asserted by stepping time (`advance(499)`: nothing
yet; `advance(1)`: the frame), not by reading a timestamp off a frame. A behavior or scenario that waits for
an answer of the fake CSMS between two timed waits arms its next timer only once that real answer arrived,
so on the socket transport a long sequence is advanced with `advanceInSteps` (500 ms by default) instead of
one jump; the memory transport has no such limit.
`runScenario.ts` next to it runs a scenario definition on the same station and clock. The engine's own tests are
`engine.bun.test.ts` there, and `BehaviorRegistry.test.ts` and `ChargerState.test.ts` under
`packages/core/src/cp/application/`.

The tests of loading code are `apps/cli/src/__tests__/behavior.bun.test.ts` (flags, loader, `behavior build`
including the syntax checks that keep a behavior loadable on k6), `behaviorCodeIsNotRemote.bun.test.ts` (code-like `load_scenario` data stays data),
`scripts/__tests__/behaviorEslint.bun.test.ts` (the ESLint config), `service.engineStatePersistence.bun.test.ts`
and the template's own `examples/behaviors/flaky-firmware.bun.test.ts` (same seed, same frames).

The tests of stage E (hooks, send interception, assignment, reload) are, in `packages/core/src/test/behavior/`,
`hooks.bun.test.ts` (delivery order, re-entrancy, throwing and async hooks, same seed same hash),
`beforeSend.bun.test.ts` (rewrite and drop on Heartbeat, MeterValues, StartTransaction, `ctx.send`, the `ocppCall`
path, 2.x aliases, SOAP refusal), `reload.bun.test.ts` (`replaceBehavior`: in-flight exchange, `ctx.state`, grace
time) and `responseHelpers.bun.test.ts` (`ctx.accepted` / `ctx.rejected`); in `apps/cli`, `behaviorLibrary.bun.test.ts`
(select, reload, fresh temporary imports) and `server/__tests__/behaviorAssignment.bun.test.ts` (the control-plane
methods, persistence, and that no code or path is accepted); `exportK6.bun.test.ts` and `packages/k6-host/src/__tests__/`
for the k6 export (the engine bundle, ids across execution segments, the frame meter). `scripts/verify/e2e/behaviorsDaemon.ts` drives the real daemon end to end.

The tests of the scenario 1.5 features are `scenario15.bun.test.ts` (one test per row of the runtime
contract in the [Charger engine](../concepts/charger-engine.md#scenario-schema-15)) and
`ScenarioExecutor`-level `callResponse.test.ts`. The acceptance tests for #566 are
`acceptance566.bun.test.ts`: for OCPP 1.6 and 2.0.1 and for a JSON scenario and a code behavior alike, an
incoming `UpdateFirmware` is matched, replaced completely, answered and followed by notifications whose
payloads, order and delays the owner chose (the default sequence never runs); concurrent calls, cancellation
(of an open CALL and of a running sequence) and disconnect cleanup are covered, and `UnlockConnector` shows
the mechanism is not specific to firmware.

## Two engines compared

A change that only makes the engine faster must leave everything visible as it was, to the watt-hour. The golden
wire test cannot show that: its cases are short and its frames normalized. `packages/core/src/test/equivalence/`
runs the engines of two checkouts on the same cases and compares the records byte for byte: the raw frames with
their ids and timestamps, the public events, and the state a reader gets (operating point, registers, SoC, vehicle,
runtime snapshot).

```sh
git worktree add --detach ../before origin/main
(cd ../before && bun install --frozen-lockfile)
bun scripts/compare-engines.ts --against ../before --mixes 200
```

- `cases.ts` has written cases per OCPP version, each about one thing that changes what a session draws or when it
  is read, and `mixedCase(seed)`, which draws a station and 45 minutes of anything from a seed. Half of the drawn
  actions fall on a full second.
- Each case runs in five ways: one long step, steps of 7.3 s, with a listener on every register change, on a
  `ScaledClock` (a power of two, so that instants stay exact), and with timers that fire up to 12 ms late as on the
  platform clock. The lateness depends on the due instant only, so both engines see the same one. Late timers are the
  one way that is not compared byte for byte: what a second late or early changes is allowed (`firstDifferenceBeyond`:
  1.1 s, and the larger of 30 and 1 % for a quantity), the entries and their text are not.
- `equivalence.bun.test.ts` runs in CI on this checkout alone: the way time is moved must not show in the record.
  It also counts the timers an hour of charging fires, which is what makes a large fleet slow and, unlike a duration,
  is the same number on every machine.

## Does anything actually launch the desktop daemon?

Yes, since #319 — and the answer used to be no, which is why the
[desktop app](../entities/desktop-app.md) shipped a daemon that exited 1 on
spawn for about 30 releases. CI compiled the sidecar (`bun build --compile`,
the "release smoke" step added for #281) but never ran it, so a failure that
only exists in the compiled binary was invisible.

`apps/cli/src/build/__tests__/tauriSidecarWebConsole.bun.test.ts` closes that class.
It runs under `bun run test:bun` on every pull request, takes ~12 s
(the compile dominates; the binary is built once in `beforeAll` and reused),
and it:

- compiles `apps/cli/src/main.ts` the way `scripts/build-tauri-sidecar.sh` does;
- **parses the arguments out of `src-tauri/src/lib.rs`'s `DAEMON_ARGS`**
  rather than keeping its own copy, so the test cannot silently disagree with
  what Tauri spawns;
- reads `POLL_TIMEOUT_MS` and `HEALTH_PATH` from `public/splash.html` and
  requires health inside the same budget the splash screen gives it — a
  process that exits 1 and one that never becomes ready are the same failure
  to the user, and both fail the test;
- asserts `GET /` actually returns the console it was pointed at (a sentinel
  in a fixture `index.html`, so no `vite build` is needed), across the
  resource-dir, dist-beside-the-binary and macOS `.app` layouts;
- asserts the failure path names every directory it searched.

Not covered here: `tauri build` itself, and therefore the Rust side and the
`bundle.resources` mapping. Those need a Rust toolchain and a real bundle.
