import { afterEach, describe, expect, it } from "bun:test";
import * as path from "path";
import type { ScenarioDefinition } from "@ocpp-cp-simulator/core/cp/application/scenario/ScenarioTypes";

import {
  ARRAY_MAX_ITEMS,
  SCENARIO_ID_MAX,
} from "@ocpp-cp-simulator/contracts/limits";
import {
  cleanup,
  TestWatchBackend,
  collectReloadEvents,
  createConnectedCp,
  csmsUrl,
  loadedDelay,
  loadedDelaySeconds,
  openClient,
  openSession,
  rpc,
  runnableScenario,
  scenario,
  startWatchingServer,
  tempDir,
  waitFor,
  writeFile,
} from "./kit";

afterEach(cleanup);

describe("a run's cleanup only ever tears down its own run (#314)", () => {
  it("does not let a stopped run delete the executor that replaced it", async () => {
    // `stopScenario` drops the executor synchronously and leaves that run's
    // `finally` queued. Anything that starts a replacement inside that window —
    // a drained reload whose definition auto-starts, which is what
    // `reset_scenario` used to do — would then have its executor, run id and
    // transcript deleted by the run it replaced.
    const dir = tempDir();
    const file = writeFile(dir, "s.json", runnableScenario("supersede", 30));
    const backend = new TestWatchBackend();
    const server = await startWatchingServer(backend);
    const socket = await openClient(server);
    await createConnectedCp(server, socket, "CP-SUPERSEDE");
    await rpc(socket, "load_scenario", { connector: 1, file }, "CP-SUPERSEDE");

    const service = server.registry.get("CP-SUPERSEDE");
    if (!service) throw new Error("CP-SUPERSEDE missing");
    service.runScenario(1, "supersede");
    expect(service.isScenarioRunning("supersede")).toBe(true);

    // All in one tick, exactly as a synchronous drain would: stop, replace the
    // definition, start again. The stopped run's `finally` lands afterwards.
    service.stopScenario(1, "supersede");
    service.loadScenario(1, JSON.parse(runnableScenario("supersede", 30)));
    service.runScenario(1, "supersede");
    expect(service.isScenarioRunning("supersede")).toBe(true);

    // Let the superseded run's queued cleanup run.
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(service.isScenarioRunning("supersede")).toBe(true);
    // …and it did not record a terminal verdict over the live run either.
    expect(service.getScenarioStatus(1, "supersede")?.state).not.toBe(
      "completed",
    );
  });

  it("reset_scenario leaves the drain to the run it stopped", async () => {
    // The same hazard through the path that produced it: reset stops the run
    // and used to announce the settle synchronously, inside that window.
    const dir = tempDir();
    const file = writeFile(dir, "s.json", runnableScenario("reset-race", 30));
    const backend = new TestWatchBackend();
    const server = await startWatchingServer(backend);
    const socket = await openClient(server);
    const events = collectReloadEvents(socket);
    await rpc(socket, "events.subscribe", { scope: "file-reload" });
    await createConnectedCp(server, socket, "CP-RESET-RACE");
    await rpc(socket, "load_scenario", { connector: 1, file }, "CP-RESET-RACE");

    const service = server.registry.get("CP-RESET-RACE");
    if (!service) throw new Error("CP-RESET-RACE missing");
    service.runScenario(1, "reset-race");
    backend.save(file, runnableScenario("reset-race", 7));
    await waitFor(
      () => events.some((e) => e.outcome === "deferred"),
      "a deferral event",
    );

    service.resetScenario(1, "reset-race");
    // Observed synchronously, because that is the whole point: the drain must
    // NOT have run inside `resetScenario`, where the stopped run's `finally` is
    // still queued behind it. Announcing there is what let a reloaded
    // definition auto-start into a window that then tore it down.
    expect(loadedDelaySeconds(server, "CP-RESET-RACE", "reset-race")).toBe(30);

    // Still drained — by the stopped run's own post-cleanup notification.
    await waitFor(
      () => loadedDelaySeconds(server, "CP-RESET-RACE", "reset-race") === 7,
      "the held reload to land after the stopped run's cleanup",
    );
  });
});

describe("no drain runs inside a synchronous teardown (#314)", () => {
  it("applies a held reload after stopTransaction has finished unwinding", async () => {
    // `transactionChange` fires from inside `ChargePoint.stopTransaction`, with
    // the transaction already null but auto-reset and scheduled-availability
    // cleanup still to come. Draining there starts a new run against a
    // half-torn-down connector — an open gate is not the same as a finished
    // teardown, which is what four ordering bugs here had in common.
    const dir = tempDir();
    const file = writeFile(dir, "s.json", scenario("teardown", 11));
    const backend = new TestWatchBackend();
    const server = await startWatchingServer(backend);
    const socket = await openClient(server);
    const events = collectReloadEvents(socket);
    await rpc(socket, "events.subscribe", { scope: "file-reload" });
    await createConnectedCp(server, socket, "CP-TEARDOWN");
    await rpc(socket, "load_scenario", { connector: 1, file }, "CP-TEARDOWN");

    const service = server.registry.get("CP-TEARDOWN");
    if (!service) throw new Error("CP-TEARDOWN missing");
    expect(await openSession(server, "CP-TEARDOWN", "TAG-TD")).toBe("TAG-TD");
    backend.save(file, scenario("teardown", 22));
    await waitFor(
      () => events.some((e) => e.outcome === "deferred"),
      "a deferral event",
    );

    service.stopTransaction(1);
    // Observed synchronously: the notification is queued, so nothing can have
    // been reloaded before `stopTransaction` finished its own cleanup.
    expect(loadedDelay(server, "CP-TEARDOWN", "teardown")).toBe(11);

    await waitFor(
      () => loadedDelay(server, "CP-TEARDOWN", "teardown") === 22,
      "the held reload to land once the teardown completed",
    );
  });
});

describe("a drain never runs in its caller's stack (#314)", () => {
  it("does not apply a held reload from inside the registry mutation that released it", async () => {
    // `syncFromRegistry` is the second drain trigger, and it is driven by
    // `onInitChange`, which `CPRegistry` fires *synchronously* from
    // `instantiate()`, the tail of `update()`, `remove()` and `shutdownAll()`.
    // A drain calls `loadScenario`, which can auto-start a run that snapshots
    // connector state — the same hazard the settled hook's microtask exists to
    // prevent, reached through the other channel. So the release lands after
    // the mutation returns, never inside it.
    const dir = tempDir();
    const file = writeFile(dir, "s.json", scenario("stack", 11));
    const backend = new TestWatchBackend();
    const server = await startWatchingServer(backend);
    const socket = await openClient(server);
    const events = collectReloadEvents(socket);
    await rpc(socket, "events.subscribe", { scope: "file-reload" });
    await createConnectedCp(server, socket, "CP-STACK");
    await rpc(socket, "load_scenario", { connector: 1, file }, "CP-STACK");

    const before = server.registry.get("CP-STACK");
    if (!before) throw new Error("CP-STACK missing");
    expect(await openSession(server, "CP-STACK", "TAG-ST")).toBe("TAG-ST");
    backend.save(file, scenario("stack", 22));
    await waitFor(
      () => events.some((e) => e.outcome === "deferred"),
      "the edit to be held for the open session",
    );

    // The rebuild ends the session and pings `onInitChange` twice, the second
    // time with the scenarios back — so this is the call that releases the
    // held definition. It must not have released it by the time it returns.
    const init = before.getInit();
    server.registry.update(init);
    expect(loadedDelay(server, "CP-STACK", "stack")).toBe(11);

    await waitFor(
      () => loadedDelay(server, "CP-STACK", "stack") === 22,
      "the held reload to land on a later turn",
    );
  });
});

describe("the envelope bound is checked against the whole snapshot (#314)", () => {
  it("refuses an edit a sibling scenario would push over the size cap", async () => {
    // The reloaded file is well inside 256 KiB; the *push* is not.
    // `scenario-definitions-changed` carries every definition on the connector,
    // so validating only the edited one leaves the same failure one door along:
    // the reload lands, is reported `applied`, and the push that would tell the
    // editor about it throws and is swallowed.
    const dir = tempDir();
    const file = writeFile(dir, "s.json", scenario("small", 11));
    const backend = new TestWatchBackend();
    const server = await startWatchingServer(backend);
    const socket = await openClient(server);
    const events = collectReloadEvents(socket);
    await rpc(socket, "events.subscribe", { scope: "file-reload" });
    await rpc(socket, "cp.create", {
      cpId: "CP-SIBLING",
      wsUrl: csmsUrl(),
      connectors: 1,
    });
    await rpc(socket, "load_scenario", { connector: 1, file }, "CP-SIBLING");

    // Loaded on the service directly, because the RPC caps a single definition
    // at the same bound — a connector only reaches this state from inside, out
    // of a template fan-out or a definition that grew after it was loaded.
    const service = server.registry.get("CP-SIBLING");
    if (!service) throw new Error("CP-SIBLING missing");
    const sibling = JSON.parse(scenario("sibling-big", 1)) as {
      description?: string;
    };
    sibling.description = "x".repeat(300_000);
    service.loadScenario(1, sibling as unknown as ScenarioDefinition);

    backend.save(file, scenario("small", 22));
    await waitFor(() => events.length > 0, "a rejection event");
    expect(events[0]?.outcome).toBe("rejected");
    expect(events[0]?.error).toContain("sibling-big");
    expect(loadedDelay(server, "CP-SIBLING", "small")).toBe(11);

    // Drop the sibling and the very same edit goes through — proof the refusal
    // was about the snapshot, not about the file.
    await rpc(
      socket,
      "remove_scenario",
      { connector: 1, scenarioId: "sibling-big" },
      "CP-SIBLING",
    );
    backend.save(file, scenario("small", 33));
    await waitFor(
      () => events.some((e) => e.outcome === "applied"),
      "the edit to land once the oversized sibling is gone",
    );
    expect(loadedDelay(server, "CP-SIBLING", "small")).toBe(33);
  });

  it("refuses an edit when the connector holds more scenarios than fit", async () => {
    // The other half of the same envelope: `definitions` is capped at
    // ARRAY_MAX_ITEMS entries. A per-definition size check says nothing about
    // how many of them there are.
    const dir = tempDir();
    const file = writeFile(dir, "s.json", scenario("crowded", 11));
    const backend = new TestWatchBackend();
    const server = await startWatchingServer(backend);
    const socket = await openClient(server);
    const events = collectReloadEvents(socket);
    await rpc(socket, "events.subscribe", { scope: "file-reload" });
    await rpc(socket, "cp.create", {
      cpId: "CP-CROWDED",
      wsUrl: csmsUrl(),
      connectors: 1,
    });
    await rpc(socket, "load_scenario", { connector: 1, file }, "CP-CROWDED");

    const service = server.registry.get("CP-CROWDED");
    if (!service) throw new Error("CP-CROWDED missing");
    // One past the cap counting the watched scenario itself.
    for (let i = 0; i < ARRAY_MAX_ITEMS; i += 1) {
      service.loadScenario(
        1,
        JSON.parse(scenario(`filler-${i}`, 1)) as ScenarioDefinition,
      );
    }

    backend.save(file, scenario("crowded", 22));
    await waitFor(() => events.length > 0, "a rejection event");
    expect(events[0]?.outcome).toBe("rejected");
    expect(events[0]?.error).toContain(`${ARRAY_MAX_ITEMS}`);
    expect(loadedDelay(server, "CP-CROWDED", "crowded")).toBe(11);
  });
});

describe("every scenario id in the registry fits the envelope (#314)", () => {
  it("refuses a file whose id is longer than the event field can carry", async () => {
    // A definition arriving as an RPC *object* is bounded whole by
    // SCENARIO_MAX_BYTES, so its id cannot reach the envelope's cap. One read
    // from a file passes through no object schema at all: an id past the cap
    // loaded happily, and then every `file-reload` event naming it failed
    // validation and was swallowed — the scenario ran and nobody was told.
    // Bounded at the load gate, so the invariant holds however it arrived.
    const dir = tempDir();
    const huge = JSON.parse(scenario("x", 11)) as Record<string, unknown>;
    huge.id = "i".repeat(SCENARIO_ID_MAX + 1);
    const file = writeFile(dir, "s.json", JSON.stringify(huge));
    const backend = new TestWatchBackend();
    const server = await startWatchingServer(backend);
    const socket = await openClient(server);
    await rpc(socket, "cp.create", {
      cpId: "CP-HUGEID",
      wsUrl: csmsUrl(),
      connectors: 1,
    });

    await expect(
      rpc(socket, "load_scenario", { connector: 1, file }, "CP-HUGEID"),
    ).rejects.toThrow();
    // Nothing loaded, and nothing watched behind it.
    // `cp.create` seeds a default scenario, so the question is whether *this*
    // id got in, not how many scenarios exist.
    expect(
      server.registry.get("CP-HUGEID")?.getScenario(1, huge.id as string) ??
        null,
    ).toBeNull();
    expect(server.fileReload?.watchedPaths()).toEqual([]);

    // Exactly at the bound is accepted, so this is the envelope's limit and
    // not an arbitrary tightening.
    huge.id = "i".repeat(SCENARIO_ID_MAX);
    const ok = writeFile(dir, "ok.json", JSON.stringify(huge));
    const loaded = await rpc(
      socket,
      "load_scenario",
      { connector: 1, file: ok },
      "CP-HUGEID",
    );
    expect(loaded.scenarioId).toBe(huge.id);
  });
});

describe("a hold is never left waiting on something that is gone (#314)", () => {
  it("reports and unregisters when the connector a reload waits on is removed", async () => {
    // The gate holds a reload while the connector is mid-session, and waits for
    // `transactionChange(null)` to release it. `remove_connector` disposes the
    // connector without ever emitting that, so the hold could never end: the
    // thing being waited on was destroyed rather than released. The operator is
    // told — a `rejected` event naming the connector — rather than left with a
    // silently discarded edit or a watch on a file that can never apply.
    const dir = tempDir();
    const file = writeFile(dir, "s.json", scenario("orphaned", 11));
    const backend = new TestWatchBackend();
    const server = await startWatchingServer(backend);
    const socket = await openClient(server);
    const events = collectReloadEvents(socket);
    await rpc(socket, "events.subscribe", { scope: "file-reload" });
    await createConnectedCp(server, socket, "CP-ORPHAN", { connectors: 2 });
    await rpc(socket, "load_scenario", { connector: 1, file }, "CP-ORPHAN");

    // Mid-session, so the edit is held rather than applied.
    expect(await openSession(server, "CP-ORPHAN", "TAG-OR")).toBe("TAG-OR");
    backend.save(file, scenario("orphaned", 22));
    await waitFor(
      () => events.some((e) => e.outcome === "deferred"),
      "the edit to be held for the open session",
    );

    // The connector goes away underneath the hold.
    await rpc(socket, "remove_connector", { connector: 1 }, "CP-ORPHAN");

    await waitFor(
      () => events.some((e) => e.outcome === "rejected"),
      "the hold to be resolved rather than left waiting",
    );
    const rejection = events.find((e) => e.outcome === "rejected");
    expect(rejection?.error).toContain("was removed");
    // The watch is dropped with it: nothing can apply this file any more.
    expect(server.fileReload?.watchedPaths()).toEqual([]);
  });

  it("releases a held reload after a StartTransaction CALLERROR", async () => {
    // The trigger, not the condition. `cleanTransaction` stamps `stopTime`, so
    // the gate reads open — and emits neither `transactionChange(null)` nor a
    // settle, so nothing re-reads it. Correcting the predicate last round left
    // the hold waiting on a condition that was already satisfied. What closes
    // it is the status transition the CALLERROR recovery performs, which every
    // connector reports and which the drain now listens to.
    const dir = tempDir();
    const file = writeFile(dir, "s.json", scenario("callerror-hold", 11));
    const backend = new TestWatchBackend();
    const server = await startWatchingServer(backend);
    const socket = await openClient(server);
    const events = collectReloadEvents(socket);
    await rpc(socket, "events.subscribe", { scope: "file-reload" });
    await createConnectedCp(server, socket, "CP-CE-HOLD");
    await rpc(socket, "load_scenario", { connector: 1, file }, "CP-CE-HOLD");

    const service = server.registry.get("CP-CE-HOLD");
    if (!service) throw new Error("CP-CE-HOLD missing");
    expect(await openSession(server, "CP-CE-HOLD", "TAG-CEH")).toBe("TAG-CEH");
    backend.save(file, scenario("callerror-hold", 22));
    await waitFor(
      () => events.some((e) => e.outcome === "deferred"),
      "the edit to be held for the open session",
    );

    // `handleCallError`'s recovery before #491, which left the closed
    // transaction attached (a snapshot persisted then still restores it that
    // way): clean the transaction, then return the connector to Available.
    // Nothing else happens afterwards.
    const chargePoint = (
      service as unknown as {
        _chargePoint: {
          cleanTransaction(connectorId: number): void;
          updateConnectorStatus(connectorId: number, status: string): void;
        };
      }
    )._chargePoint;
    chargePoint.cleanTransaction(1);
    chargePoint.updateConnectorStatus(1, "Available");

    await waitFor(
      () => loadedDelay(server, "CP-CE-HOLD", "callerror-hold") === 22,
      "the held reload to land after the failed StartTransaction",
    );
  });

  it("rejects a hold whose connector a cp.update removed", async () => {
    // The same stranding in a different costume. A rebuild that drops
    // connectors is permanent for the holds attached to them, and the hold
    // branch treated every rebuild as the temporary window — so the question
    // "is this connector gone?" was never reached.
    const dir = tempDir();
    const file = writeFile(dir, "s.json", scenario("shrunk", 11));
    const backend = new TestWatchBackend();
    const server = await startWatchingServer(backend);
    const socket = await openClient(server);
    const events = collectReloadEvents(socket);
    await rpc(socket, "events.subscribe", { scope: "file-reload" });
    await createConnectedCp(server, socket, "CP-SHRINK", { connectors: 2 });
    await rpc(socket, "load_scenario", { connector: 2, file }, "CP-SHRINK");
    expect(server.fileReload?.watchedPaths()).toEqual([path.resolve(file)]);

    // Held: connector 2 is mid-session when the edit lands.
    const service = server.registry.get("CP-SHRINK");
    if (!service) throw new Error("CP-SHRINK missing");
    service.startTransaction(2, "TAG-SH");
    await waitFor(
      () => service.hasOpenTransaction(2),
      "a transaction to open on connector 2",
    );
    backend.save(file, scenario("shrunk", 22));
    await waitFor(
      () => events.some((e) => e.outcome === "deferred"),
      "the edit to be held for the open session",
    );

    // The rebuild drops the connector the hold belongs to.
    await rpc(socket, "cp.update", {
      cpId: "CP-SHRINK",
      wsUrl: csmsUrl(),
      connectors: 1,
    });

    await waitFor(
      () => events.some((e) => e.outcome === "rejected"),
      "the hold to be reported rather than stranded by the rebuild",
    );
    expect(events.find((e) => e.outcome === "rejected")?.error).toContain(
      "was removed",
    );
    expect(server.fileReload?.watchedPaths()).toEqual([]);
  });

  it("does not hold a reload behind a transaction that never ran", async () => {
    // `cleanTransaction` stamps `stopTime` and leaves the object attached —
    // as a CALLERROR `StartTransaction` did before #491, and as a snapshot
    // persisted then restores it — and no `transactionChange(null)` follows.
    // A gate keyed on "an object is attached" therefore closed with
    // nothing able to reopen it. It asks whether a session is *running*, which
    // is the definition the rest of the codebase already uses.
    const dir = tempDir();
    const file = writeFile(dir, "s.json", scenario("callerror", 11));
    const backend = new TestWatchBackend();
    const server = await startWatchingServer(backend);
    const socket = await openClient(server);
    await createConnectedCp(server, socket, "CP-CALLERROR");
    await rpc(socket, "load_scenario", { connector: 1, file }, "CP-CALLERROR");

    const service = server.registry.get("CP-CALLERROR");
    if (!service) throw new Error("CP-CALLERROR missing");
    expect(await openSession(server, "CP-CALLERROR", "TAG-CE")).toBe("TAG-CE");
    // What the CALLERROR recovery did before #491: clean the transaction,
    // leaving the stopped object attached. Reached through the charge point,
    // because that is where `cleanTransaction` lives.
    const chargePoint = (
      service as unknown as {
        _chargePoint: {
          cleanTransaction(connectorId: number): void;
          getConnector(id: number): { transaction: unknown } | undefined;
        };
      }
    )._chargePoint;
    chargePoint.cleanTransaction(1);
    // The object is still attached, and the gate nonetheless reads the
    // connector as idle.
    expect(chargePoint.getConnector(1)?.transaction).not.toBeNull();
    expect(service.hasOpenTransaction(1)).toBe(false);

    // With the gate asking the right question this applies immediately.
    backend.save(file, scenario("callerror", 22));
    await waitFor(
      () => loadedDelay(server, "CP-CALLERROR", "callerror") === 22,
      "the reload to apply to a connector whose session never ran",
    );
  });
});
