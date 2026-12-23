import { afterEach, describe, expect, it } from "bun:test";
import * as fs from "fs";
import * as path from "path";
import { BunSqliteDatabase } from "@ocpp-cp-simulator/core/cp/infrastructure/persistence/BunSqliteDatabase";
import type { Database } from "@ocpp-cp-simulator/core/cp/domain/persistence/Database";
import type { ScenarioDefinition } from "@ocpp-cp-simulator/core/cp/application/scenario/ScenarioTypes";

import { startTestServer } from "../socketHarness";
import {
  cleanup,
  TestWatchBackend,
  closeSession,
  collectReloadEvents,
  createConnectedCp,
  csmsUrl,
  databases,
  loadedDelay,
  loadedDelaySeconds,
  openClient,
  openSession,
  rpc,
  runnableScenario,
  scenario,
  servers,
  startWatchingServer,
  tempDir,
  waitFor,
  writeFile,
} from "./kit";

afterEach(cleanup);

describe("a held scenario reload survives the run that blocked it (#314)", () => {
  it("applies the held definition when the run ends by itself", async () => {
    // The common path, and the one that used to drop the reload silently:
    // `scenario_completed` is emitted from inside the run, while the executor
    // is still registered, so a drain triggered by it re-deferred and then
    // waited for a further event that a run ending normally never sends.
    const dir = tempDir();
    const file = writeFile(dir, "s.json", runnableScenario("held-run", 0.4));
    const backend = new TestWatchBackend();
    const server = await startWatchingServer(backend);
    const socket = await openClient(server);
    const events = collectReloadEvents(socket);
    await rpc(socket, "events.subscribe", { scope: "file-reload" });
    await createConnectedCp(server, socket, "CP-RUN");
    await rpc(socket, "load_scenario", { connector: 1, file }, "CP-RUN");

    const service = server.registry.get("CP-RUN");
    if (!service) throw new Error("CP-RUN missing");
    service.runScenario(1, "held-run");
    // Guard the guard: a reload that arrived after the run had already
    // finished would never be deferred, and would pass for the wrong reason.
    expect(service.isScenarioRunning("held-run")).toBe(true);
    // The run, not a transaction, is what holds this reload back — nothing
    // here ever emits transaction_stopped.
    expect(service.hasOpenTransaction(1)).toBe(false);

    backend.save(file, runnableScenario("held-run", 9));
    await waitFor(
      () => events.some((e) => e.outcome === "deferred"),
      "a deferral event",
    );
    expect(loadedDelaySeconds(server, "CP-RUN", "held-run")).toBe(0.4);

    await waitFor(
      () => !service.isScenarioRunning("held-run"),
      "the run to finish on its own",
    );
    await waitFor(
      () => events.some((e) => e.outcome === "applied"),
      "the held reload to land once the run settled",
    );
    expect(loadedDelaySeconds(server, "CP-RUN", "held-run")).toBe(9);
  });

  it("applies the held definition when the run is stopped by hand", async () => {
    // The other terminal state, and since the run terminators left
    // DRAIN_EVENTS the post-cleanup hook is the *only* thing that releases a
    // reload held behind a manually stopped run. `stopScenario` drops the
    // executor synchronously and emits `scenario_completed` itself, which no
    // longer drains anything — so this pins the hook, not that event.
    const dir = tempDir();
    const file = writeFile(dir, "s.json", runnableScenario("stopped-run", 30));
    const backend = new TestWatchBackend();
    const server = await startWatchingServer(backend);
    const socket = await openClient(server);
    const events = collectReloadEvents(socket);
    await rpc(socket, "events.subscribe", { scope: "file-reload" });
    await createConnectedCp(server, socket, "CP-STOP");
    await rpc(socket, "load_scenario", { connector: 1, file }, "CP-STOP");

    const service = server.registry.get("CP-STOP");
    if (!service) throw new Error("CP-STOP missing");
    service.runScenario(1, "stopped-run");
    // A 30-second delay node: the run cannot end on its own inside this test,
    // so only the stop can be what releases the held definition.
    expect(service.isScenarioRunning("stopped-run")).toBe(true);
    expect(service.hasOpenTransaction(1)).toBe(false);

    backend.save(file, runnableScenario("stopped-run", 7));
    await waitFor(
      () => events.some((e) => e.outcome === "deferred"),
      "a deferral event",
    );
    expect(loadedDelaySeconds(server, "CP-STOP", "stopped-run")).toBe(30);

    await rpc(
      socket,
      "stop_scenario",
      { connector: 1, scenarioId: "stopped-run" },
      "CP-STOP",
    );
    await waitFor(
      () => events.some((e) => e.outcome === "applied"),
      "the held reload to land after the manual stop",
    );
    expect(loadedDelaySeconds(server, "CP-STOP", "stopped-run")).toBe(7);
  });

  it("rejects an unloadable edit outright instead of holding it", async () => {
    // `isScenarioShape` used to ask only for `id`, `nodes` and `edges`, so an
    // edit that dropped `name` reached `applyOrDefer`, was held behind the run,
    // and had its bytes recorded as the baseline — and `loadScenario`'s own
    // gate then rejected them when the hold released. The reload was lost in
    // the way that matters: the baseline said the charge point already held
    // those bytes, so the next save of the *same* text would be a no-op. The
    // reload path runs the load's gate before accepting anything for deferral.
    // Since the gates were unified a missing `name` is filled in, so the
    // unloadable edit here is one whose `name` is not a string: it clears the
    // shape check and only the gate refuses it.
    const dir = tempDir();
    const file = writeFile(dir, "s.json", runnableScenario("gate-run", 30));
    const backend = new TestWatchBackend();
    const server = await startWatchingServer(backend);
    const socket = await openClient(server);
    const events = collectReloadEvents(socket);
    await rpc(socket, "events.subscribe", { scope: "file-reload" });
    await createConnectedCp(server, socket, "CP-GATE");
    await rpc(socket, "load_scenario", { connector: 1, file }, "CP-GATE");

    const service = server.registry.get("CP-GATE");
    if (!service) throw new Error("CP-GATE missing");
    service.runScenario(1, "gate-run");
    expect(service.isScenarioRunning("gate-run")).toBe(true);

    const unloadable = JSON.parse(runnableScenario("gate-run", 7)) as Record<
      string,
      unknown
    >;
    unloadable.name = 42;
    backend.save(file, JSON.stringify(unloadable));
    await waitFor(
      () => events.some((e) => e.outcome === "rejected"),
      "an immediate rejection",
    );
    // The discriminating pair: rejected, and never held. A hold would have been
    // reported as `deferred` and would have cached these bytes.
    expect(events.some((e) => e.outcome === "deferred")).toBe(false);
    expect(events.find((e) => e.outcome === "rejected")?.error).toContain(
      'scenario "name" must be a string',
    );
    expect(loadedDelaySeconds(server, "CP-GATE", "gate-run")).toBe(30);

    // And the baseline was not poisoned: a valid edit still defers and applies.
    backend.save(file, runnableScenario("gate-run", 5));
    await waitFor(
      () => events.some((e) => e.outcome === "deferred"),
      "the valid edit to be held behind the run",
    );
    await rpc(
      socket,
      "stop_scenario",
      { connector: 1, scenarioId: "gate-run" },
      "CP-GATE",
    );
    await waitFor(
      () => events.some((e) => e.outcome === "applied"),
      "the held valid edit to land",
    );
    expect(loadedDelaySeconds(server, "CP-GATE", "gate-run")).toBe(5);
  });
});

describe("a scenario that is gone stays gone (#314)", () => {
  it("logs the name the gate fills in on a reload", async () => {
    // `--watch` runs the same gate as the load; a file that dropped its
    // `name` is filled in (the id) and the operator is told so on the
    // daemon's log, as `loadScenario` does for an RPC load.
    const dir = tempDir();
    const file = writeFile(dir, "s.json", runnableScenario("named-run", 30));
    const backend = new TestWatchBackend();
    const server = await startWatchingServer(backend);
    const socket = await openClient(server);
    const events = collectReloadEvents(socket);
    await rpc(socket, "events.subscribe", { scope: "file-reload" });
    await createConnectedCp(server, socket, "CP-NAMELESS");
    await rpc(socket, "load_scenario", { connector: 1, file }, "CP-NAMELESS");

    const nameless = JSON.parse(runnableScenario("named-run", 7)) as Record<
      string,
      unknown
    >;
    delete nameless.name;
    const lines: string[] = [];
    const write = process.stderr.write.bind(process.stderr);
    process.stderr.write = ((
      chunk: string | Uint8Array,
      ...rest: unknown[]
    ) => {
      lines.push(String(chunk));
      return (write as (...args: unknown[]) => boolean)(chunk, ...rest);
    }) as typeof process.stderr.write;
    try {
      backend.save(file, JSON.stringify(nameless));
      await waitFor(
        () => events.some((e) => e.outcome === "applied"),
        "the nameless edit to land",
      );
    } finally {
      process.stderr.write = write;
    }
    expect(loadedDelaySeconds(server, "CP-NAMELESS", "named-run")).toBe(7);
    expect(
      server.registry.get("CP-NAMELESS")?.getScenario(1, "named-run")?.name,
    ).toBe("named-run");
    expect(
      lines.some((l) =>
        l.includes(`[watch] ${file}: scenario has no "name"; using the id`),
      ),
    ).toBe(true);
  });
  it("stops watching the file behind a removed scenario", async () => {
    const dir = tempDir();
    const file = writeFile(dir, "s.json", scenario("removed-scenario", 11));
    const backend = new TestWatchBackend();
    const server = await startWatchingServer(backend);
    const socket = await openClient(server);
    const events = collectReloadEvents(socket);
    await rpc(socket, "events.subscribe", { scope: "file-reload" });
    await rpc(socket, "cp.create", {
      cpId: "CP-RM",
      wsUrl: csmsUrl(),
      connectors: 1,
    });
    await rpc(socket, "load_scenario", { connector: 1, file }, "CP-RM");
    expect(server.fileReload?.watchedPaths()).toContain(file);

    const removal = await rpc(
      socket,
      "remove_scenario",
      { connector: 1, scenarioId: "removed-scenario" },
      "CP-RM",
    );
    expect(removal.removed).toBe(true);
    expect(server.fileReload?.watchedPaths()).not.toContain(file);

    backend.save(file, scenario("removed-scenario", 22));
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(events).toHaveLength(0);
    const service = server.registry.get("CP-RM");
    expect(service?.listScenarios(1).map((s) => s.scenarioId)).not.toContain(
      "removed-scenario",
    );
  });

  it("does not re-create a scenario removed without going through the RPC", async () => {
    // Removal has paths the control plane never sees — a template instance
    // superseded by a newer one, the web console replacing a connector's whole
    // set. The reload path itself has to refuse to resurrect, not just the
    // handler that happens to know about the watcher.
    const dir = tempDir();
    const file = writeFile(dir, "s.json", scenario("gone-scenario", 55));
    const backend = new TestWatchBackend();
    const server = await startWatchingServer(backend);
    const socket = await openClient(server);
    const events = collectReloadEvents(socket);
    await rpc(socket, "events.subscribe", { scope: "file-reload" });
    await rpc(socket, "cp.create", {
      cpId: "CP-RM-DIRECT",
      wsUrl: csmsUrl(),
      connectors: 1,
    });
    await rpc(socket, "load_scenario", { connector: 1, file }, "CP-RM-DIRECT");

    const service = server.registry.get("CP-RM-DIRECT");
    if (!service) throw new Error("CP-RM-DIRECT missing");
    expect(service.removeScenario(1, "gone-scenario")).toBe(true);
    // Nothing has told the watcher yet: the file is still watched.
    expect(server.fileReload?.watchedPaths()).toContain(file);

    backend.save(file, scenario("gone-scenario", 66));
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(service.listScenarios(1).map((s) => s.scenarioId)).not.toContain(
      "gone-scenario",
    );
    expect(events).toHaveLength(0);
    // …and the stale registration is dropped rather than retried forever.
    expect(server.fileReload?.watchedPaths()).not.toContain(file);
  });

  it("stops watching the file once an inline definition takes over the id", async () => {
    const dir = tempDir();
    const file = writeFile(dir, "s.json", scenario("swapped", 11));
    const backend = new TestWatchBackend();
    const server = await startWatchingServer(backend);
    const socket = await openClient(server);
    const events = collectReloadEvents(socket);
    await rpc(socket, "events.subscribe", { scope: "file-reload" });
    await rpc(socket, "cp.create", {
      cpId: "CP-INLINE",
      wsUrl: csmsUrl(),
      connectors: 1,
    });
    await rpc(socket, "load_scenario", { connector: 1, file }, "CP-INLINE");
    expect(server.fileReload?.watchedPaths()).toContain(file);

    await rpc(
      socket,
      "load_scenario",
      { connector: 1, scenario: JSON.parse(scenario("swapped", 33)) },
      "CP-INLINE",
    );
    expect(server.fileReload?.watchedPaths()).not.toContain(file);

    backend.save(file, scenario("swapped", 44));
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(events).toHaveLength(0);
    // The hand-written definition is the live one; the abandoned file is not.
    expect(loadedDelay(server, "CP-INLINE", "swapped")).toBe(33);
  });
});

describe("a held reload survives the charge point being rebuilt (#314)", () => {
  it("applies once cp.update has replaced the charge point", async () => {
    // `cp.update` tears the service down and builds a replacement. That ends
    // the transaction holding the reload back, but it also takes the old
    // service's lifecycle handlers with it, so nothing would ever retry.
    const dir = tempDir();
    const file = writeFile(dir, "s.json", scenario("rebuilt", 11));
    const backend = new TestWatchBackend();
    const server = await startWatchingServer(backend);
    const socket = await openClient(server);
    const events = collectReloadEvents(socket);
    await rpc(socket, "events.subscribe", { scope: "file-reload" });
    await createConnectedCp(server, socket, "CP-REBUILD");
    await rpc(socket, "load_scenario", { connector: 1, file }, "CP-REBUILD");

    expect(await openSession(server, "CP-REBUILD", "TAG-REBUILD")).toBe(
      "TAG-REBUILD",
    );
    backend.save(file, scenario("rebuilt", 22));
    await waitFor(
      () => events.some((e) => e.outcome === "deferred"),
      "a deferral event",
    );
    expect(loadedDelay(server, "CP-REBUILD", "rebuilt")).toBe(11);

    // No transaction is ever stopped on the *new* service — the rebuild is the
    // only thing that ends the session.
    await rpc(socket, "cp.update", {
      cpId: "CP-REBUILD",
      wsUrl: server.registry.get("CP-REBUILD")?.getInit().wsUrl,
      connectors: 1,
      vendor: "RebuiltVendor",
    });
    await waitFor(
      () => events.some((e) => e.outcome === "applied"),
      "the held reload to land after the rebuild",
    );
    expect(loadedDelay(server, "CP-REBUILD", "rebuilt")).toBe(22);
    expect(server.registry.get("CP-REBUILD")?.getInit().vendor).toBe(
      "RebuiltVendor",
    );
  });
});

describe("a reload reaches the scenario editor (#314)", () => {
  it("pushes scenario-definitions-changed as well as file-reload", async () => {
    // The console subscribes through `subscribeScenarioDefinitions`, which is
    // the `scenario-definitions` scope — it never sees a `file-reload`
    // envelope, so an open editor kept showing the graph the daemon had
    // stopped executing.
    const dir = tempDir();
    const file = writeFile(dir, "s.json", scenario("edited-live", 11));
    const backend = new TestWatchBackend();
    const server = await startWatchingServer(backend);
    const socket = await openClient(server);
    interface DefinitionsEvent {
      readonly kind?: string;
      readonly cpId?: string;
      readonly connectorId?: number;
      readonly definitions?: ReadonlyArray<{
        readonly id?: string;
        readonly nodes?: ReadonlyArray<{ readonly data?: unknown }>;
      }>;
    }
    const definitionEvents: DefinitionsEvent[] = [];
    socket.on("event", (envelope: DefinitionsEvent) => {
      if (envelope?.kind === "scenario-definitions") {
        definitionEvents.push(envelope);
      }
    });
    await rpc(socket, "events.subscribe", { scope: "scenario-definitions" });
    await rpc(socket, "cp.create", {
      cpId: "CP-EDITOR",
      wsUrl: csmsUrl(),
      connectors: 1,
    });
    await rpc(socket, "load_scenario", { connector: 1, file }, "CP-EDITOR");
    definitionEvents.length = 0;

    backend.save(file, scenario("edited-live", 22));
    await waitFor(
      () => definitionEvents.length > 0,
      "a scenario-definitions-changed push",
    );
    const pushed = definitionEvents.at(-1);
    expect(pushed?.cpId).toBe("CP-EDITOR");
    expect(pushed?.connectorId).toBe(1);
    const reloaded = pushed?.definitions?.find((d) => d.id === "edited-live");
    expect(
      (reloaded?.nodes?.[0]?.data as { duration?: number } | undefined)
        ?.duration,
    ).toBe(22);
  });
});

describe("a rejected save never becomes the baseline (#314)", () => {
  it("retries the same bytes after loadScenario refused them", async () => {
    // `loadScenario` can refuse a definition the file parsed fine (here: no
    // `id`, which its gate requires). Recording that text as already-seen made
    // the operator's next save of the *same* content an early return — no
    // retry, no event, and the connector left on the old graph until the bytes
    // changed again. The idTag path has always avoided this; the two must
    // agree.
    const dir = tempDir();
    const file = writeFile(dir, "s.json", scenario("baseline-keep", 11));
    const backend = new TestWatchBackend();
    const server = await startWatchingServer(backend);
    const socket = await openClient(server);
    const events = collectReloadEvents(socket);
    await rpc(socket, "events.subscribe", { scope: "file-reload" });
    await rpc(socket, "cp.create", {
      cpId: "CP-BASELINE",
      wsUrl: csmsUrl(),
      connectors: 1,
    });
    await rpc(socket, "load_scenario", { connector: 1, file }, "CP-BASELINE");

    // Structurally a scenario (id/nodes/edges) so it clears the watcher's own
    // shape check, but with a `name` `assertLoadableScenario` refuses — so
    // the reload is rejected after parsing. It used to use a bad
    // `targetType`, which stopped working once a reload began pinning the
    // target to what was loaded: the bad value never reaches the load any
    // more, which is the point of that rule.
    const unloadable = JSON.stringify({
      ...JSON.parse(scenario("baseline-keep", 22)),
      name: 42,
    });
    backend.save(file, unloadable);
    await waitFor(() => events.length > 0, "a rejection event");
    expect(events[0]?.outcome).toBe("rejected");
    expect(loadedDelay(server, "CP-BASELINE", "baseline-keep")).toBe(11);

    // Saving the very same bytes again must be judged afresh, not written off.
    backend.save(file, unloadable);
    await waitFor(
      () => events.length > 1,
      "a second rejection for the same bytes",
    );
    expect(events[1]?.outcome).toBe("rejected");

    // …and the next good save still lands.
    backend.save(file, scenario("baseline-keep", 33));
    await waitFor(
      () => events.some((e) => e.outcome === "applied"),
      "the recovery to land",
    );
    expect(loadedDelay(server, "CP-BASELINE", "baseline-keep")).toBe(33);
  });

  it("never puts the file's own contents in the reload event", async () => {
    // A scenario file that does not parse used to be reported with the
    // runtime's message, which quotes the offending bytes — so a half-saved
    // file put a fragment of itself on the control plane, where any subscriber
    // can read it.
    const dir = tempDir();
    const file = writeFile(dir, "s.json", scenario("no-echo", 11));
    const backend = new TestWatchBackend();
    const server = await startWatchingServer(backend);
    const socket = await openClient(server);
    const events = collectReloadEvents(socket);
    await rpc(socket, "events.subscribe", { scope: "file-reload" });
    await rpc(socket, "cp.create", {
      cpId: "CP-NOECHO",
      wsUrl: csmsUrl(),
      connectors: 1,
    });
    await rpc(socket, "load_scenario", { connector: 1, file }, "CP-NOECHO");

    backend.save(file, "hunter2-topsecret-value not json at all");
    await waitFor(() => events.length > 0, "a rejection event");
    expect(events[0]?.outcome).toBe("rejected");
    expect(events[0]?.error).toContain("not valid JSON");
    expect(events[0]?.error).not.toContain("hunter2-topsecret-value");
    expect(events[0]?.error).not.toContain("hunter2");
  });
});

describe("a write between the load and the watch is not lost (#314)", () => {
  it("picks up a write that lands while the watch is being established", async () => {
    // `load_scenario` reads the file, loads it, and only then registers a
    // watch. Nothing is looking in between: the write produces no event, and
    // the baseline ends up holding those very bytes, so the connector stays on
    // the old graph permanently rather than until the next edit.
    const dir = tempDir();
    const file = writeFile(dir, "s.json", scenario("raced", 11));
    const backend = new TestWatchBackend();
    const server = await startWatchingServer(backend);
    const socket = await openClient(server);
    const events = collectReloadEvents(socket);
    await rpc(socket, "events.subscribe", { scope: "file-reload" });
    await rpc(socket, "cp.create", {
      cpId: "CP-RACE",
      wsUrl: csmsUrl(),
      connectors: 1,
    });
    // The window, reproduced at its narrowest: the file changes as the watch is
    // opened — after the definition was loaded, before anything can observe it.
    backend.onWatch = (watched) => {
      if (watched !== dir) return;
      backend.onWatch = null;
      fs.writeFileSync(file, scenario("raced", 22));
    };

    await rpc(socket, "load_scenario", { connector: 1, file }, "CP-RACE");

    await waitFor(
      () => events.some((e) => e.outcome === "applied"),
      "the missed write to be reconciled at registration",
    );
    expect(loadedDelay(server, "CP-RACE", "raced")).toBe(22);
  });

  it("keeps the loaded text as the baseline, not whatever is on disk later", async () => {
    // The wider half of the same window is between the *caller's* read and the
    // registration, which the caller closes by handing over the text it loaded.
    // Re-reading the file here instead would record the newer bytes as
    // already-seen and the edit would never be applied.
    const dir = tempDir();
    const file = writeFile(dir, "s.json", scenario("handover", 11));
    const loadedText = fs.readFileSync(file, "utf-8");
    const backend = new TestWatchBackend();
    const server = await startWatchingServer(backend);
    const socket = await openClient(server);
    const events = collectReloadEvents(socket);
    await rpc(socket, "events.subscribe", { scope: "file-reload" });
    await rpc(socket, "cp.create", {
      cpId: "CP-HANDOVER",
      wsUrl: csmsUrl(),
      connectors: 1,
    });
    await rpc(
      socket,
      "load_scenario",
      { connector: 1, scenario: JSON.parse(loadedText) },
      "CP-HANDOVER",
    );
    // The file has moved on since the caller read it.
    fs.writeFileSync(file, scenario("handover", 22));

    server.fileReload?.registerScenarioFile({
      filePath: file,
      cpId: "CP-HANDOVER",
      connectorId: 1,
      scenarioId: "handover",
      loadedText,
    });

    await waitFor(
      () => events.some((e) => e.outcome === "applied"),
      "the newer file to be applied at registration",
    );
    expect(loadedDelay(server, "CP-HANDOVER", "handover")).toBe(22);
  });
});

describe("a held reload lands even with auto-reset-to-Available off (#314)", () => {
  it("applies when the transaction is cleared, not when it is announced", async () => {
    // `ChargePoint.stopTransaction` emits `transaction_stopped` and the
    // `Finishing` status *before* `connector.stopTransaction()` clears the
    // transaction, so a drain keyed on either still sees `hasOpenTransaction()`
    // true. With auto-reset off there is no later `Available` to retry on, and
    // the valid definition used to sit deferred forever.
    const dir = tempDir();
    const file = writeFile(dir, "s.json", scenario("no-reset", 11));
    const backend = new TestWatchBackend();
    const server = await startWatchingServer(backend);
    const socket = await openClient(server);
    const events = collectReloadEvents(socket);
    await rpc(socket, "events.subscribe", { scope: "file-reload" });
    await createConnectedCp(server, socket, "CP-NORESET");
    await rpc(socket, "load_scenario", { connector: 1, file }, "CP-NORESET");

    await rpc(
      socket,
      "set_auto_reset_to_available",
      { connector: 1, enabled: false },
      "CP-NORESET",
    );
    const service = server.registry.get("CP-NORESET");
    if (!service) throw new Error("CP-NORESET missing");
    // Guard the guard: with auto-reset still on, the connector would go
    // Available after the stop and the `connector_status` backstop would drain,
    // hiding the defect this test exists for.
    expect(service.getStatus().connectors[0]?.autoResetToAvailable).toBe(false);

    expect(await openSession(server, "CP-NORESET", "TAG-NR")).toBe("TAG-NR");
    backend.save(file, scenario("no-reset", 22));
    await waitFor(
      () => events.some((e) => e.outcome === "deferred"),
      "a deferral event",
    );
    expect(loadedDelay(server, "CP-NORESET", "no-reset")).toBe(11);

    await closeSession(server, "CP-NORESET");
    await waitFor(
      () => events.some((e) => e.outcome === "applied"),
      "the held reload to land once the transaction was actually cleared",
    );
    expect(loadedDelay(server, "CP-NORESET", "no-reset")).toBe(22);
  });

  it("applies when reset_scenario drops the transaction", async () => {
    // `resetScenario` clears the transaction through the setter, which emits no
    // `transactionChange` at all — so it needs its own announcement or a reload
    // held behind that transaction has nothing to release it.
    const dir = tempDir();
    const file = writeFile(dir, "s.json", scenario("reset-drop", 11));
    const backend = new TestWatchBackend();
    const server = await startWatchingServer(backend);
    const socket = await openClient(server);
    const events = collectReloadEvents(socket);
    await rpc(socket, "events.subscribe", { scope: "file-reload" });
    await createConnectedCp(server, socket, "CP-RESET");
    await rpc(socket, "load_scenario", { connector: 1, file }, "CP-RESET");

    const service = server.registry.get("CP-RESET");
    if (!service) throw new Error("CP-RESET missing");
    expect(await openSession(server, "CP-RESET", "TAG-RS")).toBe("TAG-RS");
    backend.save(file, scenario("reset-drop", 22));
    await waitFor(
      () => events.some((e) => e.outcome === "deferred"),
      "a deferral event",
    );

    service.resetScenario(1, "reset-drop");
    await waitFor(
      () => events.some((e) => e.outcome === "applied"),
      "the held reload to land after the reset",
    );
    expect(loadedDelay(server, "CP-RESET", "reset-drop")).toBe(22);
  });
});

describe("a reload the control plane could not announce is refused (#314)", () => {
  it("rejects a scenario too large for the definitions envelope", async () => {
    // A scenario *file* has no size bound of its own, but the
    // `scenario-definitions-changed` envelope caps one definition at 256 KiB.
    // Applied first and validated second, the reload would land, be reported
    // `applied`, and then the push telling subscribers about it would throw and
    // be swallowed — an editor left drawing a graph the daemon had dropped.
    const dir = tempDir();
    const file = writeFile(dir, "s.json", scenario("too-big", 11));
    const backend = new TestWatchBackend();
    const server = await startWatchingServer(backend);
    const socket = await openClient(server);
    const events = collectReloadEvents(socket);
    await rpc(socket, "events.subscribe", { scope: "file-reload" });
    await rpc(socket, "cp.create", {
      cpId: "CP-BIG",
      wsUrl: csmsUrl(),
      connectors: 1,
    });
    await rpc(socket, "load_scenario", { connector: 1, file }, "CP-BIG");

    const oversized = JSON.parse(scenario("too-big", 22)) as {
      nodes: Array<Record<string, unknown>>;
      description?: string;
    };
    oversized.description = "x".repeat(300_000);
    backend.save(file, JSON.stringify(oversized));

    await waitFor(() => events.length > 0, "a rejection event");
    expect(events[0]?.outcome).toBe("rejected");
    expect(events[0]?.error).toContain("the control plane can carry");
    // The contract a malformed file gets: the previous definition stays.
    expect(loadedDelay(server, "CP-BIG", "too-big")).toBe(11);

    // …and a file back under the bound still lands.
    backend.save(file, scenario("too-big", 33));
    await waitFor(
      () => events.some((e) => e.outcome === "applied"),
      "the recovery to land",
    );
    expect(loadedDelay(server, "CP-BIG", "too-big")).toBe(33);
  });
});

describe("a reload replaces a definition, it never moves a scenario (#314)", () => {
  it("keeps a control-plane scenario on the target it was loaded with", async () => {
    // Scenarios registered through `load_scenario { file }` get no `prepare`,
    // so nothing re-derived their target: an edited `targetId` was accepted
    // while the scenario stayed mapped to the connector it was registered on,
    // and `ScenarioExecutor` then waited on a connector its runtime callbacks
    // were not operating on. The startup flags are the deliberate opposite —
    // there the target *is* re-derived per reload.
    const dir = tempDir();
    const file = writeFile(dir, "s.json", scenario("pinned", 11));
    const backend = new TestWatchBackend();
    const server = await startWatchingServer(backend);
    const socket = await openClient(server);
    const events = collectReloadEvents(socket);
    await rpc(socket, "events.subscribe", { scope: "file-reload" });
    await rpc(socket, "cp.create", {
      cpId: "CP-PINNED",
      wsUrl: csmsUrl(),
      connectors: 2,
    });
    await rpc(socket, "load_scenario", { connector: 1, file }, "CP-PINNED");
    expect(
      server.registry.get("CP-PINNED")?.getScenario(1, "pinned")?.targetId,
    ).toBe(1);

    // The operator repoints the file at connector 2.
    const repointed = JSON.parse(scenario("pinned", 22)) as Record<
      string,
      unknown
    >;
    repointed.targetId = 2;
    backend.save(file, JSON.stringify(repointed));
    await waitFor(
      () => events.some((e) => e.outcome === "applied"),
      "the edit to land",
    );

    // The new graph is live on the connector it was registered for, and its
    // target still names that connector.
    const loaded = server.registry.get("CP-PINNED")?.getScenario(1, "pinned");
    expect(
      (loaded?.nodes[0] as { data?: { duration?: number } })?.data?.duration,
    ).toBe(22);
    expect(loaded?.targetId).toBe(1);
    expect(loaded?.targetType).toBe("connector");
  });
});

describe("a rejection is never lost to the field it is written into (#314)", () => {
  it("bounds an oversized sibling id in the overflow message", async () => {
    // A file-loaded definition gets only minimal shape validation, so its `id`
    // is whatever the file says. One over 64 KiB embedded whole into the
    // overflow rejection pushed the envelope's `error` past its own bound, the
    // push threw, and the bridge logged it — so the reload was judged correctly
    // and the subscriber saw nothing at all. Third instance of that family.
    const dir = tempDir();
    const file = writeFile(dir, "s.json", scenario("bounded", 11));
    const backend = new TestWatchBackend();
    const server = await startWatchingServer(backend);
    const socket = await openClient(server);
    const events = collectReloadEvents(socket);
    await rpc(socket, "events.subscribe", { scope: "file-reload" });
    await rpc(socket, "cp.create", {
      cpId: "CP-BOUNDED",
      wsUrl: csmsUrl(),
      connectors: 1,
    });
    await rpc(socket, "load_scenario", { connector: 1, file }, "CP-BOUNDED");

    // A sibling that is over the definition cap *because* its id is enormous,
    // so the message that names it is the thing that overflows.
    const service = server.registry.get("CP-BOUNDED");
    if (!service) throw new Error("CP-BOUNDED missing");
    // Long enough to overflow the envelope's 64 KiB `error` field when quoted,
    // but inside the load gate's own id bound — which is the only way this can
    // now be reached, and is exactly the case the truncation is for.
    const hugeId = "s".repeat(100_000);
    const sibling = JSON.parse(scenario(hugeId, 1)) as ScenarioDefinition & {
      description?: string;
    };
    sibling.description = "x".repeat(200_000);
    service.loadScenario(1, sibling);

    backend.save(file, scenario("bounded", 22));
    await waitFor(
      () => events.some((e) => e.outcome === "rejected"),
      "the rejection to actually reach the subscriber",
    );
    const rejection = events.find((e) => e.outcome === "rejected");
    expect(rejection?.error?.length).toBeLessThanOrEqual(65_536);
    expect(rejection?.error).toContain("the control plane can carry");
    // The previous definition is still loaded, as for any rejection.
    expect(loadedDelay(server, "CP-BOUNDED", "bounded")).toBe(11);
  });
});

describe("a reload that could not be stored is not `applied` (#314)", () => {
  it("reports rejected and keeps the bytes retryable when the write fails", async () => {
    // `loadScenario` installs the definition synchronously and persists in the
    // background, swallowing a rejected write — so reporting on its return
    // announced `applied` for a change a restart undoes, and advanced the
    // baseline so the operator's retry of the very same bytes was dismissed as
    // a duplicate. Both are claims about durable state, so both now wait for
    // the write to settle.
    const dir = tempDir();
    const file = writeFile(dir, "s.json", scenario("nodisk", 11));
    const db = BunSqliteDatabase.open(path.join(dir, "state.sqlite"));
    databases.push(db);
    const backend = new TestWatchBackend();
    const server = await startWatchingServer(backend, db);
    const socket = await openClient(server);
    const events = collectReloadEvents(socket);
    await rpc(socket, "events.subscribe", { scope: "file-reload" });
    await rpc(socket, "cp.create", {
      cpId: "CP-NODISK",
      wsUrl: csmsUrl(),
      connectors: 1,
    });
    await rpc(socket, "load_scenario", { connector: 1, file }, "CP-NODISK");

    // The store goes away — a full disk or a SQLITE_BUSY looks the same from
    // here: the write rejects and the in-memory load does not.
    db.close();
    backend.save(file, scenario("nodisk", 22));

    await waitFor(
      () => events.some((e) => e.outcome === "rejected"),
      "the failed write to be reported as a rejection",
    );
    const rejection = events.find((e) => e.outcome === "rejected");
    expect(rejection?.error).toContain("could not be stored");
    // Never `applied`: that is the claim the operator would have acted on.
    expect(events.some((e) => e.outcome === "applied")).toBe(false);
    // The definition really is live — the report says so rather than
    // pretending nothing happened.
    expect(loadedDelay(server, "CP-NODISK", "nodisk")).toBe(22);
  });

  it("clears the baseline a held edit had already claimed when its write fails", async () => {
    // The interleaving the other two miss. A deferred edit becomes the baseline
    // when it is *accepted*, long before it is applied — so when the drain
    // finally installs it and the durable write then fails, the bytes are
    // already sitting in the baseline claiming to have landed. `applyOrDefer`
    // returned "accepted", so the drain's own clearing does not fire; only the
    // report of the failed write can take it back.
    const dir = tempDir();
    const file = writeFile(dir, "s.json", scenario("held-nodisk", 11));
    const real = BunSqliteDatabase.open(path.join(dir, "state.sqlite"));
    databases.push(real);
    let failNextScenarioWrite = false;
    const flaky: Database = {
      exec: (sql) => real.exec(sql),
      run: (sql, params) => {
        if (failNextScenarioWrite && sql.includes("scenarios")) {
          failNextScenarioWrite = false;
          throw new Error("database is locked");
        }
        real.run(sql, params);
      },
      all: (sql, params) => real.all(sql, params),
      get: (sql, params) => real.get(sql, params),
      close: () => real.close(),
    };

    const backend = new TestWatchBackend();
    const server = await startWatchingServer(backend, flaky);
    const socket = await openClient(server);
    const events = collectReloadEvents(socket);
    await rpc(socket, "events.subscribe", { scope: "file-reload" });
    await createConnectedCp(server, socket, "CP-HELD-NODISK");
    await rpc(
      socket,
      "load_scenario",
      { connector: 1, file },
      "CP-HELD-NODISK",
    );

    // Mid-session, so the edit is held rather than applied.
    expect(await openSession(server, "CP-HELD-NODISK", "TAG-HN")).toBe(
      "TAG-HN",
    );
    const edited = scenario("held-nodisk", 22);
    backend.save(file, edited);
    await waitFor(
      () => events.some((e) => e.outcome === "deferred"),
      "the edit to be held for the open session",
    );

    // The session ends, the drain installs it — and the write fails.
    failNextScenarioWrite = true;
    await closeSession(server, "CP-HELD-NODISK");
    await waitFor(
      () => events.some((e) => e.outcome === "rejected"),
      "the failed write behind the drained edit to be reported",
    );

    // The same bytes again must be judged, not written off as the baseline.
    backend.save(file, edited);
    await waitFor(
      () => events.some((e) => e.outcome === "applied"),
      "the held bytes to be retryable after their write failed",
    );
  });

  it("re-judges the same bytes once the store recovers", async () => {
    // The other half of the rejection: the baseline goes back with it, so the
    // operator saving the very same content again is judged rather than
    // dismissed as unchanged. Without that the only way out of a transient
    // `SQLITE_BUSY` is to edit the file into something different.
    const dir = tempDir();
    const file = writeFile(dir, "s.json", scenario("flaky", 11));
    const real = BunSqliteDatabase.open(path.join(dir, "state.sqlite"));
    databases.push(real);
    // Fails the *next* scenario write and then behaves, which is what a
    // transient lock looks like from here.
    let failNextScenarioWrite = false;
    const flaky: Database = {
      exec: (sql) => real.exec(sql),
      run: (sql, params) => {
        if (failNextScenarioWrite && sql.includes("scenarios")) {
          failNextScenarioWrite = false;
          throw new Error("database is locked");
        }
        real.run(sql, params);
      },
      all: (sql, params) => real.all(sql, params),
      get: (sql, params) => real.get(sql, params),
      close: () => real.close(),
    };

    const backend = new TestWatchBackend();
    const server = await startWatchingServer(backend, flaky);
    const socket = await openClient(server);
    const events = collectReloadEvents(socket);
    await rpc(socket, "events.subscribe", { scope: "file-reload" });
    await rpc(socket, "cp.create", {
      cpId: "CP-FLAKY",
      wsUrl: csmsUrl(),
      connectors: 1,
    });
    await rpc(socket, "load_scenario", { connector: 1, file }, "CP-FLAKY");

    const edited = scenario("flaky", 22);
    failNextScenarioWrite = true;
    backend.save(file, edited);
    await waitFor(
      () => events.some((e) => e.outcome === "rejected"),
      "the failed write to be reported as a rejection",
    );

    // The very same bytes again. The baseline was cleared with the rejection,
    // so this is a reload rather than an early-out — and it now stores.
    backend.save(file, edited);
    await waitFor(
      () => events.some((e) => e.outcome === "applied"),
      "the identical bytes to be re-judged once the store recovered",
    );
    const stored = real.all<{ definition: string }>(
      "SELECT definition FROM scenarios WHERE scenario_id = ?",
      ["flaky"],
    );
    expect(
      JSON.parse(stored[0]?.definition ?? "{}").nodes?.[0]?.data?.duration,
    ).toBe(22);
  });
});

describe("the shared baseline waits for every charge point (#314)", () => {
  it("does not let a new charge point cancel a reload the others still need", async () => {
    // A healthy watcher, and the failure is an *interleaving* rather than a
    // code path — which is why an audit that enumerated callers missed it. The
    // file changes, the watcher schedules its debounced re-read, and a second
    // charge point is created inside that window. It reads disk itself, so it
    // already holds the new tags and there is nothing for the reconcile to
    // apply. Advancing the path-wide baseline there made the still-pending
    // callback exit as "unchanged", so the *first* charge point never received
    // the new tags at all. The baseline now means "every charge point backed by
    // this path holds these bytes", so it does not move while one is behind.
    const dir = tempDir();
    const file = writeFile(dir, "tags.json", JSON.stringify(["FIRST"]));
    const backend = new TestWatchBackend();
    // A long debounce makes the window deterministic instead of a race.
    const server = await startTestServer({
      watch: { debounceMs: 400, watchFactory: backend.factory },
    });
    servers.push(server);
    const socket = await openClient(server);
    await rpc(socket, "cp.create", {
      cpId: "CP-EARLY",
      wsUrl: csmsUrl(),
      connectors: 1,
      idTagPool: { file },
    });
    expect(server.registry.get("CP-EARLY")?.getInit().idTags).toEqual([
      "FIRST",
    ]);

    // The edit, and its re-read scheduled 400 ms out.
    backend.save(file, JSON.stringify(["SECOND"]));

    // Inside that window, a second charge point joins the same pool. Its own
    // create reads the file, so it is already current.
    await rpc(socket, "cp.create", {
      cpId: "CP-LATE",
      wsUrl: csmsUrl(),
      connectors: 1,
      idTagPool: { file },
    });
    expect(server.registry.get("CP-LATE")?.getInit().idTags).toEqual([
      "SECOND",
    ]);

    // The debounced callback still has work to do: the earlier charge point is
    // behind, so the baseline must not have moved.
    await waitFor(
      () => server.registry.get("CP-EARLY")?.getInit().idTags?.[0] === "SECOND",
      "the pending reload to reach the charge point created before the edit",
    );
  });
});

describe("a ConfigMap-mounted file still reloads (#314)", () => {
  it("reloads when only the projected volume's ..data symlink is renamed", async () => {
    // The layout is real: a generation directory, a `..data` symlink pointing
    // at it, and the tracked file a symlink through `..data`. The rotation is
    // real too — a new generation directory and an atomic rename of `..data`
    // over the old one, which is exactly what kubelet does on a ConfigMap
    // update. Only the *notification* is synthetic, and deliberately so: this
    // fires `rename` for `..data` alone, which is what Linux inotify reports,
    // because the tracked symlink itself is never touched. Before this, that
    // event was dropped and the reload silently stopped — with the watcher open
    // and reporting no degradation.
    const dir = tempDir();
    const gen1 = path.join(dir, "..2026_01_01");
    fs.mkdirSync(gen1);
    fs.writeFileSync(path.join(gen1, "tags.json"), JSON.stringify(["OLD"]));
    fs.symlinkSync(gen1, path.join(dir, "..data"));
    const file = path.join(dir, "tags.json");
    fs.symlinkSync(path.join("..data", "tags.json"), file);

    const backend = new TestWatchBackend();
    const server = await startWatchingServer(backend);
    const socket = await openClient(server);
    await rpc(socket, "cp.create", {
      cpId: "CP-CONFIGMAP",
      wsUrl: csmsUrl(),
      connectors: 1,
      idTagPool: { file },
    });
    expect(server.registry.get("CP-CONFIGMAP")?.getInit().idTags).toEqual([
      "OLD",
    ]);

    // kubelet's rotation: write a new generation, then swap `..data` atomically.
    const gen2 = path.join(dir, "..2026_01_02");
    fs.mkdirSync(gen2);
    fs.writeFileSync(path.join(gen2, "tags.json"), JSON.stringify(["NEW"]));
    const staging = path.join(dir, "..data_tmp");
    fs.symlinkSync(gen2, staging);
    fs.renameSync(staging, path.join(dir, "..data"));
    // The tracked file now reads through to the new generation…
    expect(fs.readFileSync(file, "utf-8")).toBe(JSON.stringify(["NEW"]));

    // …and the only event Linux delivers names `..data`, not `tags.json`.
    backend.notify(dir, "rename", "..data");
    await waitFor(
      () =>
        server.registry.get("CP-CONFIGMAP")?.getInit().idTags?.[0] === "NEW",
      "the ConfigMap rotation to reach the charge point",
    );
  });
});

describe("a rejected drain does not eat the operator's edit (#314)", () => {
  it("re-judges the same bytes after a held reload is refused", async () => {
    // `lastText` becomes the deferred bytes when a reload is *accepted* for
    // later. If the drain then refuses them — a sibling grew past the envelope
    // cap while the session was open — the connector keeps the older
    // definition, and a baseline still claiming the newer one makes the
    // operator's next save of those exact bytes an early-out. Their edit is
    // then unrecoverable without changing its content.
    const dir = tempDir();
    const file = writeFile(dir, "s.json", scenario("held-reject", 11));
    const backend = new TestWatchBackend();
    const server = await startWatchingServer(backend);
    const socket = await openClient(server);
    const events = collectReloadEvents(socket);
    await rpc(socket, "events.subscribe", { scope: "file-reload" });
    await createConnectedCp(server, socket, "CP-HELD");
    await rpc(socket, "load_scenario", { connector: 1, file }, "CP-HELD");

    const service = server.registry.get("CP-HELD");
    if (!service) throw new Error("CP-HELD missing");
    expect(await openSession(server, "CP-HELD", "TAG-HR")).toBe("TAG-HR");

    const edited = scenario("held-reject", 22);
    backend.save(file, edited);
    await waitFor(
      () => events.some((e) => e.outcome === "deferred"),
      "the edit to be held for the open session",
    );

    // Invalidated while it was held, by something the edit has no control over.
    const sibling = JSON.parse(scenario("held-sibling", 1)) as {
      description?: string;
    };
    sibling.description = "x".repeat(300_000);
    service.loadScenario(1, sibling as unknown as ScenarioDefinition);

    await closeSession(server, "CP-HELD");
    await waitFor(
      () => events.some((e) => e.outcome === "rejected"),
      "the drained reload to be refused",
    );
    expect(loadedDelay(server, "CP-HELD", "held-reject")).toBe(11);

    // The obstacle is gone; the operator saves the same file again, unchanged.
    await rpc(
      socket,
      "remove_scenario",
      { connector: 1, scenarioId: "held-sibling" },
      "CP-HELD",
    );
    backend.save(file, edited);
    await waitFor(
      () => loadedDelay(server, "CP-HELD", "held-reject") === 22,
      "the same bytes to be judged afresh and land",
    );
  });
});
