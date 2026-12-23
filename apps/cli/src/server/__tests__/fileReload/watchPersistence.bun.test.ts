import { afterEach, describe, expect, it } from "bun:test";
import * as fs from "fs";
import * as path from "path";
import { BunSqliteDatabase } from "@ocpp-cp-simulator/core/cp/infrastructure/persistence/BunSqliteDatabase";
import { rememberWatchedScenarioFile } from "../../watchedScenarioFiles";

import { connectTestClient, startTestServer } from "../socketHarness";
import {
  cleanup,
  TestWatchBackend,
  collectReloadEvents,
  csmsUrl,
  databases,
  loadedDelay,
  openClient,
  rpc,
  scenario,
  servers,
  startWatchingServer,
  tempDir,
  waitFor,
  writeFile,
} from "./kit";

afterEach(cleanup);

describe("a file edited while the daemon was down is reconciled (#314)", () => {
  it("applies the current file to a charge point restored from --state-db", async () => {
    // The half-feature this guards against: the restore brings back the tags as
    // of the last time the daemon saw the file, and recording the file's
    // *current* bytes as already-seen would then suppress the operator's next
    // save of that same content as a duplicate — the pool would stay stale.
    const dir = tempDir();
    const file = writeFile(dir, "tags.json", JSON.stringify(["BEFORE-DOWN"]));
    const dbPath = path.join(dir, "state.sqlite");

    const firstDb = BunSqliteDatabase.open(dbPath);
    databases.push(firstDb);
    const first = await startWatchingServer(new TestWatchBackend(), firstDb);
    const firstSocket = await openClient(first);
    await rpc(firstSocket, "cp.create", {
      cpId: "CP-DOWN",
      wsUrl: csmsUrl(),
      connectors: 1,
      idTagPool: { file },
    });
    expect(first.registry.get("CP-DOWN")?.getInit().idTags).toEqual([
      "BEFORE-DOWN",
    ]);
    firstSocket.disconnect();
    await first.close();
    servers.pop();
    firstDb.close();
    databases.pop();

    // Edited with the daemon stopped — no watch is running to see it.
    fs.writeFileSync(file, JSON.stringify(["AFTER-DOWN"]));

    const backend = new TestWatchBackend();
    const secondDb = BunSqliteDatabase.open(dbPath);
    databases.push(secondDb);
    const second = await startWatchingServer(backend, secondDb);
    expect(second.restored).toContain("CP-DOWN");
    expect(second.registry.get("CP-DOWN")?.getInit().idTags).toEqual([
      "AFTER-DOWN",
    ]);
    // Reconciled through applyIdTagReload, so the DB agrees too — otherwise the
    // next restart would undo it.
    const rows = secondDb.all<{ id_tags: string | null }>(
      "SELECT id_tags FROM charge_points WHERE cp_id = ?",
      ["CP-DOWN"],
    );
    expect(JSON.parse(rows[0]?.id_tags ?? "null")).toEqual(["AFTER-DOWN"]);
  });

  it("leaves an unchanged file alone", async () => {
    // The other half of the contract: reconciling must not turn every restart
    // into a reload event for files nobody touched.
    const dir = tempDir();
    const file = writeFile(dir, "tags.json", JSON.stringify(["SAME"]));
    const backend = new TestWatchBackend();
    const server = await startWatchingServer(backend);
    const socket = await openClient(server);
    const events = collectReloadEvents(socket);
    await rpc(socket, "events.subscribe", { scope: "file-reload" });
    await rpc(socket, "cp.create", {
      cpId: "CP-SAME",
      wsUrl: csmsUrl(),
      connectors: 1,
      idTagPool: { file },
    });
    // A second, unrelated charge point re-runs syncFromRegistry.
    await rpc(socket, "cp.create", {
      cpId: "CP-OTHER",
      wsUrl: csmsUrl(),
      connectors: 1,
    });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(events).toHaveLength(0);
  });
});

describe("a console upload takes a connector away from its files (#314)", () => {
  it("stops watching after scenario.definitions.replace", async () => {
    const dir = tempDir();
    const file = writeFile(dir, "s.json", scenario("uploaded", 11));
    const backend = new TestWatchBackend();
    const server = await startWatchingServer(backend);
    const socket = await openClient(server);
    const events = collectReloadEvents(socket);
    await rpc(socket, "events.subscribe", { scope: "file-reload" });
    await rpc(socket, "cp.create", {
      cpId: "CP-UPLOAD",
      wsUrl: csmsUrl(),
      connectors: 1,
    });
    await rpc(socket, "load_scenario", { connector: 1, file }, "CP-UPLOAD");
    expect(server.fileReload?.watchedPaths()).toContain(file);

    // The console replaces the connector's whole set, keeping the id.
    await rpc(socket, "scenario.definitions.replace", {
      cpId: "CP-UPLOAD",
      connectorId: 1,
      definitions: [JSON.parse(scenario("uploaded", 33))],
    });
    expect(server.fileReload?.watchedPaths()).not.toContain(file);

    backend.save(file, scenario("uploaded", 44));
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(events).toHaveLength(0);
    // The upload is still what the connector holds.
    expect(loadedDelay(server, "CP-UPLOAD", "uploaded")).toBe(33);
  });
});

describe("every charge point sharing a file is reconciled on restart (#314)", () => {
  it("applies the edit to each restored charge point, not just the first", async () => {
    // `restoreFromDatabase` re-creates the fleet one charge point at a time,
    // each firing its own registry sync. Reconciling once per *file* left every
    // charge point after the first holding the tags it was persisted with.
    const dir = tempDir();
    const file = writeFile(dir, "shared.json", JSON.stringify(["OLD"]));
    const dbPath = path.join(dir, "state.sqlite");

    const firstDb = BunSqliteDatabase.open(dbPath);
    databases.push(firstDb);
    const first = await startWatchingServer(new TestWatchBackend(), firstDb);
    // Websocket only: with the default transports the polling request is
    // still in flight when the server closes below, and the engine's "error"
    // event (ECONNRESET) lands in whichever test runs next.
    const firstSocket = await connectTestClient(first, {
      transports: ["websocket"],
    });
    firstSocket.on("error", () => {});
    for (const cpId of ["CP-SHARE-A", "CP-SHARE-B", "CP-SHARE-C"]) {
      await rpc(firstSocket, "cp.create", {
        cpId,
        wsUrl: csmsUrl(),
        connectors: 1,
        idTagPool: { file },
      });
    }
    firstSocket.disconnect();
    await first.close();
    servers.pop();
    firstDb.close();
    databases.pop();

    fs.writeFileSync(file, JSON.stringify(["NEW"]));

    const secondDb = BunSqliteDatabase.open(dbPath);
    databases.push(secondDb);
    const second = await startWatchingServer(new TestWatchBackend(), secondDb);
    for (const cpId of ["CP-SHARE-A", "CP-SHARE-B", "CP-SHARE-C"]) {
      expect(second.restored).toContain(cpId);
      expect(second.registry.get(cpId)?.getInit().idTags).toEqual(["NEW"]);
    }
  }, 20_000);
});

describe("a scenario file's watch survives a --state-db restart (#314)", () => {
  it("re-registers it and reconciles an edit made while the daemon was down", async () => {
    // The definition came back from the database either way; without the path
    // the *watch* did not, so the daemon held exactly the frozen snapshot of a
    // file it believed it was watching that the idTag half exists to prevent.
    const dir = tempDir();
    const file = writeFile(dir, "s.json", scenario("persisted-watch", 11));
    const dbPath = path.join(dir, "state.sqlite");

    const firstDb = BunSqliteDatabase.open(dbPath);
    databases.push(firstDb);
    const first = await startWatchingServer(new TestWatchBackend(), firstDb);
    const firstSocket = await openClient(first);
    await rpc(firstSocket, "cp.create", {
      cpId: "CP-WATCH-PERSIST",
      wsUrl: csmsUrl(),
      connectors: 1,
    });
    await rpc(
      firstSocket,
      "load_scenario",
      { connector: 1, file },
      "CP-WATCH-PERSIST",
    );
    expect(first.fileReload?.watchedPaths()).toContain(file);
    firstSocket.disconnect();
    await first.close();
    servers.pop();
    firstDb.close();
    databases.pop();

    // Edited with nothing running.
    fs.writeFileSync(file, scenario("persisted-watch", 22));

    const backend = new TestWatchBackend();
    const secondDb = BunSqliteDatabase.open(dbPath);
    databases.push(secondDb);
    const second = await startWatchingServer(backend, secondDb);
    expect(second.restored).toContain("CP-WATCH-PERSIST");
    // Both directions: the row was written, and the restore reads it back.
    expect(second.fileReload?.watchedPaths()).toContain(file);
    // …and registering re-reads after the watch, so the edit made while the
    // daemon was down is applied rather than adopted as a silent baseline.
    await waitFor(
      () => loadedDelay(second, "CP-WATCH-PERSIST", "persisted-watch") === 22,
      "the edit made while the daemon was down to be reconciled",
    );

    // A later edit is watched too, not just the one-off reconcile.
    backend.save(file, scenario("persisted-watch", 33));
    await waitFor(
      () => loadedDelay(second, "CP-WATCH-PERSIST", "persisted-watch") === 33,
      "the restored watch to be live",
    );
  });

  it("drops the row for a scenario the operator removed", async () => {
    const dir = tempDir();
    const file = writeFile(dir, "s.json", scenario("removed-watch", 11));
    const dbPath = path.join(dir, "state.sqlite");
    const firstDb = BunSqliteDatabase.open(dbPath);
    databases.push(firstDb);
    const first = await startWatchingServer(new TestWatchBackend(), firstDb);
    const firstSocket = await openClient(first);
    await rpc(firstSocket, "cp.create", {
      cpId: "CP-WATCH-RM",
      wsUrl: csmsUrl(),
      connectors: 1,
    });
    await rpc(
      firstSocket,
      "load_scenario",
      { connector: 1, file },
      "CP-WATCH-RM",
    );
    await rpc(
      firstSocket,
      "remove_scenario",
      { connector: 1, scenarioId: "removed-watch" },
      "CP-WATCH-RM",
    );
    expect(firstDb.all("SELECT path FROM watched_scenario_files")).toHaveLength(
      0,
    );
    firstSocket.disconnect();
    await first.close();
    servers.pop();
    firstDb.close();
    databases.pop();

    const secondDb = BunSqliteDatabase.open(dbPath);
    databases.push(secondDb);
    const second = await startWatchingServer(new TestWatchBackend(), secondDb);
    expect(second.fileReload?.watchedPaths()).toEqual([]);
  });
});

describe("a failed persist does not become the baseline (#314)", () => {
  it("reports the failure and judges the same bytes again", async () => {
    // `applyIdTagReload` mutates the live pool and then writes it back. A
    // transient SQLITE_BUSY or a full disk throws after the mutation: caching
    // the new text first left persisted state stale, emitted no outcome at all,
    // and made a retry of those same bytes an early return.
    const dir = tempDir();
    const file = writeFile(dir, "tags.json", JSON.stringify(["P1"]));
    const dbPath = path.join(dir, "state.sqlite");
    const database = BunSqliteDatabase.open(dbPath);
    const backend = new TestWatchBackend();
    const server = await startWatchingServer(backend, database);
    const socket = await openClient(server);
    const events = collectReloadEvents(socket);
    await rpc(socket, "events.subscribe", { scope: "file-reload" });
    await rpc(socket, "cp.create", {
      cpId: "CP-PERSIST-FAIL",
      wsUrl: csmsUrl(),
      connectors: 1,
      idTagPool: { file },
    });

    // The write-back now fails; the in-memory mutation still happens first.
    database.close();

    backend.save(file, JSON.stringify(["P2"]));
    await waitFor(() => events.length > 0, "a rejection event");
    expect(events[0]?.outcome).toBe("rejected");
    expect(events[0]?.cpId).toBe("CP-PERSIST-FAIL");

    // The same bytes again must be judged afresh, not written off as a
    // duplicate — the baseline records what landed, not what was read.
    backend.save(file, JSON.stringify(["P2"]));
    await waitFor(
      () => events.length > 1,
      "a second rejection for the same bytes",
    );
    expect(events[1]?.outcome).toBe("rejected");
  });
});

describe("a watch row does not depend on --watch to be cleaned up (#314)", () => {
  it("remove_scenario and definitions.replace drop their rows with no watcher", async () => {
    // Both cleanups used to sit behind `fileReload`. On a daemon running
    // without `--watch` the rows survived, and a later watched restart
    // reattached files the operator had already replaced or deleted.
    const dir = tempDir();
    const removed = writeFile(dir, "a.json", scenario("row-removed", 11));
    const replaced = writeFile(dir, "b.json", scenario("row-replaced", 12));
    const dbPath = path.join(dir, "state.sqlite");

    const db = BunSqliteDatabase.open(dbPath);
    databases.push(db);
    const watching = await startWatchingServer(new TestWatchBackend(), db);
    const firstSocket = await openClient(watching);
    await rpc(firstSocket, "cp.create", {
      cpId: "CP-ROWS",
      wsUrl: csmsUrl(),
      connectors: 2,
    });
    await rpc(
      firstSocket,
      "load_scenario",
      { connector: 1, file: removed },
      "CP-ROWS",
    );
    await rpc(
      firstSocket,
      "load_scenario",
      { connector: 2, file: replaced },
      "CP-ROWS",
    );
    expect(db.all("SELECT path FROM watched_scenario_files")).toHaveLength(2);
    firstSocket.disconnect();
    await watching.close();
    servers.pop();

    // Restarted WITHOUT --watch.
    const plain = await startTestServer({ database: db });
    servers.push(plain);
    const socket = await openClient(plain);
    expect(plain.fileReload).toBeNull();
    await rpc(
      socket,
      "remove_scenario",
      { connector: 1, scenarioId: "row-removed" },
      "CP-ROWS",
    );
    await rpc(socket, "scenario.definitions.replace", {
      cpId: "CP-ROWS",
      connectorId: 2,
      definitions: [JSON.parse(scenario("row-replaced", 99))],
    });

    // Both rows gone, with nothing watching anything.
    expect(db.all("SELECT path FROM watched_scenario_files")).toHaveLength(0);
  });

  it("an inline replacement without --watch does not leave the file live", async () => {
    // The row is a fact about stored state. Cleaned up only behind the flag, a
    // daemon restarted without `--watch` left it for a later watched restart to
    // reattach — overwriting the definition installed in between.
    const dir = tempDir();
    const file = writeFile(dir, "s.json", scenario("flagless", 11));
    const dbPath = path.join(dir, "state.sqlite");

    const firstDb = BunSqliteDatabase.open(dbPath);
    databases.push(firstDb);
    const first = await startWatchingServer(new TestWatchBackend(), firstDb);
    const firstSocket = await openClient(first);
    await rpc(firstSocket, "cp.create", {
      cpId: "CP-FLAGLESS",
      wsUrl: csmsUrl(),
      connectors: 1,
    });
    await rpc(
      firstSocket,
      "load_scenario",
      { connector: 1, file },
      "CP-FLAGLESS",
    );
    expect(firstDb.all("SELECT path FROM watched_scenario_files")).toHaveLength(
      1,
    );
    firstSocket.disconnect();
    await first.close();
    servers.pop();

    // Restarted WITHOUT --watch; the operator replaces the scenario by hand.
    const plain = await startTestServer({ database: firstDb });
    servers.push(plain);
    const plainSocket = await openClient(plain);
    expect(plain.fileReload).toBeNull();
    await rpc(plainSocket, "cp.create", {
      cpId: "CP-FLAGLESS",
      wsUrl: csmsUrl(),
      connectors: 1,
    }).catch(() => undefined);
    await rpc(
      plainSocket,
      "load_scenario",
      { connector: 1, scenario: JSON.parse(scenario("flagless", 33)) },
      "CP-FLAGLESS",
    );
    // The row is gone even though nothing was watching.
    expect(firstDb.all("SELECT path FROM watched_scenario_files")).toHaveLength(
      0,
    );
    plainSocket.disconnect();
    await plain.close();
    servers.pop();

    // A later watched restart must not reattach the abandoned file.
    const backend = new TestWatchBackend();
    const third = await startWatchingServer(backend, firstDb);
    expect(third.fileReload?.watchedPaths()).toEqual([]);
    backend.save(file, scenario("flagless", 44));
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(loadedDelay(third, "CP-FLAGLESS", "flagless")).toBe(33);
  });
});

describe("the origin is stored state, not watcher state (#314)", () => {
  it("records where a scenario came from on a daemon without --watch", async () => {
    // The other direction of the rule that made the cleanup unconditional. The
    // row was written from inside `registerScenarioFile`, so a `--state-db`
    // daemon started without `--watch` recorded no origin at all — and a later
    // restart *with* `--watch` had nothing to restore, leaving the persisted
    // scenario silently unwatched.
    const dir = tempDir();
    const file = writeFile(dir, "s.json", scenario("origin", 11));
    const db = BunSqliteDatabase.open(path.join(dir, "state.sqlite"));
    databases.push(db);

    const plain = await startTestServer({ database: db });
    servers.push(plain);
    const plainSocket = await openClient(plain);
    expect(plain.fileReload).toBeNull();
    await rpc(plainSocket, "cp.create", {
      cpId: "CP-ORIGIN",
      wsUrl: csmsUrl(),
      connectors: 1,
    });
    await rpc(
      plainSocket,
      "load_scenario",
      { connector: 1, file },
      "CP-ORIGIN",
    );
    const rows = db.all<{ path: string }>(
      "SELECT path FROM watched_scenario_files",
    );
    expect(rows).toHaveLength(1);
    // Absolute, the way a watcher resolves it, so the row it reads back matches.
    expect(rows[0]?.path).toBe(path.resolve(file));
    plainSocket.disconnect();
    await plain.close();
    servers.pop();

    // The restart the row exists for.
    const backend = new TestWatchBackend();
    const watching = await startWatchingServer(backend, db);
    expect(watching.fileReload?.watchedPaths()).toEqual([path.resolve(file)]);
    backend.save(file, scenario("origin", 22));
    await waitFor(
      () => loadedDelay(watching, "CP-ORIGIN", "origin") === 22,
      "the restored watch to pick up an edit",
    );
  });
});

describe("bookkeeping never fails the RPC that already happened (#314)", () => {
  it("loads the scenario even when the origin row cannot be written", async () => {
    // The row is written after the load, because it keys on the scenario id the
    // load returns — so unlike the idTag pool this one cannot be persisted
    // first. A `SQLITE_BUSY` or a full disk propagating from here would return
    // an error for an RPC whose effect has already happened: the caller told
    // nothing was loaded while the charge point runs it. The write is
    // best-effort and loud instead.
    const dir = tempDir();
    const file = writeFile(dir, "s.json", scenario("bookkeep", 11));
    const db = BunSqliteDatabase.open(path.join(dir, "state.sqlite"));
    databases.push(db);
    const backend = new TestWatchBackend();
    const server = await startWatchingServer(backend, db);
    const socket = await openClient(server);
    await rpc(socket, "cp.create", {
      cpId: "CP-BOOKKEEP",
      wsUrl: csmsUrl(),
      connectors: 1,
    });

    // The database goes away between the create and the load.
    db.close();

    const loaded = await rpc(
      socket,
      "load_scenario",
      { connector: 1, file },
      "CP-BOOKKEEP",
    );
    expect(loaded.scenarioId).toBe("bookkeep");
    // The RPC succeeded and the definition really is live…
    expect(loadedDelay(server, "CP-BOOKKEEP", "bookkeep")).toBe(11);
    // …and the watch still works for this run; only its durability was lost.
    expect(server.fileReload?.watchedPaths()).toContain(path.resolve(file));
  });
});

describe("pinning distinguishes absent-on-purpose from missing (#314)", () => {
  it("leaves a chargePoint-wide scenario without a targetId", async () => {
    // The pin copies the live definition's target so a reload cannot move a
    // scenario. A `chargePoint`-wide definition has no `targetId` deliberately,
    // and a nullish fallback filled it in from the registration on the first
    // reload — changing the live *and* persisted definition, and making
    // `scenario_status` advertise connector-specific constraints for a scenario
    // that has none.
    const dir = tempDir();
    const wide = JSON.parse(scenario("cp-wide", 11)) as Record<string, unknown>;
    wide.targetType = "chargePoint";
    delete wide.targetId;
    const file = writeFile(dir, "s.json", JSON.stringify(wide));
    const backend = new TestWatchBackend();
    const server = await startWatchingServer(backend);
    const socket = await openClient(server);
    const events = collectReloadEvents(socket);
    await rpc(socket, "events.subscribe", { scope: "file-reload" });
    await rpc(socket, "cp.create", {
      cpId: "CP-WIDE",
      wsUrl: csmsUrl(),
      connectors: 1,
    });
    await rpc(socket, "load_scenario", { connector: 1, file }, "CP-WIDE");
    expect(
      server.registry.get("CP-WIDE")?.getScenario(1, "cp-wide")?.targetId,
    ).toBeUndefined();

    const edited = {
      ...wide,
      ...JSON.parse(scenario("cp-wide", 22)),
    } as Record<string, unknown>;
    edited.targetType = "chargePoint";
    delete edited.targetId;
    backend.save(file, JSON.stringify(edited));
    await waitFor(
      () => events.some((e) => e.outcome === "applied"),
      "the edit to land",
    );

    const loaded = server.registry.get("CP-WIDE")?.getScenario(1, "cp-wide");
    expect(
      (loaded?.nodes[0] as { data?: { duration?: number } })?.data?.duration,
    ).toBe(22);
    expect(loaded?.targetType).toBe("chargePoint");
    expect(loaded?.targetId).toBeUndefined();
  });
});

describe("a new charge point is reconciled against disk (#314)", () => {
  it("does not overwrite tags a create just read with the last cached copy", async () => {
    // Degraded mode has to be *no worse* than no watcher, and this was worse.
    // The reconcile read the cached bytes of the last reload that landed rather
    // than the file, so when the file changed without an event reaching the
    // watcher — `fs.watch` unavailable on this filesystem, or its debounce not
    // yet run — a second charge point sharing the pool read the new tags
    // correctly at create time and then had them overwritten and persisted with
    // the stale cached list. Nothing re-read afterwards, so it stayed wrong.
    const dir = tempDir();
    const file = writeFile(dir, "tags.json", JSON.stringify(["FIRST"]));
    const db = BunSqliteDatabase.open(path.join(dir, "state.sqlite"));
    databases.push(db);
    const backend = new TestWatchBackend();
    const server = await startWatchingServer(backend, db);
    const socket = await openClient(server);
    await rpc(socket, "cp.create", {
      cpId: "CP-SHARED-A",
      wsUrl: csmsUrl(),
      connectors: 1,
      idTagPool: { file },
    });
    expect(server.registry.get("CP-SHARED-A")?.getInit().idTags).toEqual([
      "FIRST",
    ]);

    // Changed with nothing watching — written directly, no notification.
    fs.writeFileSync(file, JSON.stringify(["SECOND"]));

    await rpc(socket, "cp.create", {
      cpId: "CP-SHARED-B",
      wsUrl: csmsUrl(),
      connectors: 1,
      idTagPool: { file },
    });

    // The create read the file, so B holds the new tags — and the reconcile
    // that runs immediately after must not put the old ones back.
    expect(server.registry.get("CP-SHARED-B")?.getInit().idTags).toEqual([
      "SECOND",
    ]);
    // Nor may it persist them: the overwrite was durable, so a restart came
    // back with the stale list too.
    const stored = db.all<{ id_tags: string | null }>(
      "SELECT id_tags FROM charge_points WHERE cp_id = ?",
      ["CP-SHARED-B"],
    );
    expect(JSON.parse(stored[0]?.id_tags ?? "null")).toEqual(["SECOND"]);

    // The charge point created *before* the change stays on the tags it was
    // created with. That is the documented degraded behaviour, not a second
    // bug: reconciliation is once per charge point per file, and with no watch
    // event nothing re-reads for one that was already reconciled. What must not
    // happen is a *new* charge point being dragged backwards to join it.
    expect(server.registry.get("CP-SHARED-A")?.getInit().idTags).toEqual([
      "FIRST",
    ]);

    // …and it is recoverable, which an earlier version of this test recorded as
    // a limitation. The baseline is path-wide and only advances when *every*
    // charge point backed by the file holds those bytes, so with the first one
    // behind it did not move — and the next save of the very same content is
    // therefore judged rather than dismissed as unchanged, which is what
    // finally brings that charge point forward.
    const events = collectReloadEvents(socket);
    await rpc(socket, "events.subscribe", { scope: "file-reload" });
    backend.save(file, JSON.stringify(["SECOND"]));
    await waitFor(
      () =>
        server.registry.get("CP-SHARED-A")?.getInit().idTags?.[0] === "SECOND",
      "the re-saved file to reach the charge point left behind",
    );
    await waitFor(
      () => events.some((e) => e.outcome === "applied"),
      "the reload of the re-saved file to be announced",
    );
  });
});

describe("a restored charge point dials on the current file (#314)", () => {
  it("re-establishes the watch before the fleet is allowed to connect", async () => {
    // `restoreFromDatabase` used to dial inside its own loop, so a restored
    // charge point's persisted connect-triggered scenario could start before
    // `--watch` had re-read the file — running the graph as it was when the
    // daemon stopped, with the reload then deferred behind that stale run.
    // The rebuild and the dial are now separate calls with the restore in
    // between.
    const dir = tempDir();
    const file = writeFile(dir, "s.json", scenario("dial", 11));
    const db = BunSqliteDatabase.open(path.join(dir, "state.sqlite"));
    databases.push(db);

    const first = await startWatchingServer(new TestWatchBackend(), db);
    const firstSocket = await openClient(first);
    await rpc(firstSocket, "cp.create", {
      cpId: "CP-DIAL",
      wsUrl: csmsUrl(),
      connectors: 1,
    });
    await rpc(firstSocket, "load_scenario", { connector: 1, file }, "CP-DIAL");
    firstSocket.disconnect();
    await first.close();
    servers.pop();

    // Edited while the daemon was down.
    fs.writeFileSync(file, scenario("dial", 22));

    // The daemon's own sequence: rebuild without dialling, restore the
    // watches, then dial.
    const backend = new TestWatchBackend();
    const second = await startTestServer({
      database: db,
      watch: { debounceMs: 5, watchFactory: backend.factory },
      deferRestoredConnect: true,
    });
    servers.push(second);
    // Before anything connects, the connector already holds the edited graph.
    expect(loadedDelay(second, "CP-DIAL", "dial")).toBe(22);
    second.connectRestored();
  });
});

describe("every path that removes a definition drops its watch (#314)", () => {
  it("scenario.definitions.delete stops the file putting the definition back", async () => {
    // The third door into the same room: `remove_scenario` and
    // `scenario.definitions.replace` already unregister. `definitions.delete`
    // removes only the stored row and leaves the runtime scenario loaded — so
    // `stillLoaded` passes, the next edit reloads, and `loadScenario` persists
    // exactly the definition the operator deleted.
    const dir = tempDir();
    const file = writeFile(dir, "s.json", scenario("deleted", 11));
    const db = BunSqliteDatabase.open(path.join(dir, "state.sqlite"));
    databases.push(db);
    const backend = new TestWatchBackend();
    const server = await startWatchingServer(backend, db);
    const socket = await openClient(server);
    await rpc(socket, "cp.create", {
      cpId: "CP-DELDEF",
      wsUrl: csmsUrl(),
      connectors: 1,
    });
    await rpc(socket, "load_scenario", { connector: 1, file }, "CP-DELDEF");
    expect(server.fileReload?.watchedPaths()).toContain(file);
    expect(db.all("SELECT path FROM watched_scenario_files")).toHaveLength(1);

    await rpc(socket, "scenario.definitions.delete", {
      cpId: "CP-DELDEF",
      connectorId: 1,
      definitionId: "deleted",
    });
    expect(
      db.all("SELECT scenario_id FROM scenarios WHERE scenario_id = ?", [
        "deleted",
      ]),
    ).toHaveLength(0);
    expect(server.fileReload?.watchedPaths()).toEqual([]);
    expect(db.all("SELECT path FROM watched_scenario_files")).toHaveLength(0);

    // The edit that used to resurrect it.
    backend.save(file, scenario("deleted", 22));
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(
      db.all("SELECT scenario_id FROM scenarios WHERE scenario_id = ?", [
        "deleted",
      ]),
    ).toHaveLength(0);
  });
});

describe("watch rows are simulator state, not watcher state (#314)", () => {
  it("cp.delete drops them on a daemon started without --watch", async () => {
    const dir = tempDir();
    const file = writeFile(dir, "s.json", scenario("doomed", 11));
    const db = BunSqliteDatabase.open(path.join(dir, "state.sqlite"));
    databases.push(db);

    const watching = await startWatchingServer(new TestWatchBackend(), db);
    const firstSocket = await openClient(watching);
    await rpc(firstSocket, "cp.create", {
      cpId: "CP-DOOMED",
      wsUrl: csmsUrl(),
      connectors: 1,
    });
    await rpc(
      firstSocket,
      "load_scenario",
      { connector: 1, file },
      "CP-DOOMED",
    );
    expect(db.all("SELECT path FROM watched_scenario_files")).toHaveLength(1);
    firstSocket.disconnect();
    await watching.close();
    servers.pop();

    // Restarted without the flag; the operator deletes the charge point. The
    // row used to survive, so re-creating the same cpId later under `--watch`
    // reattached a file that charge point was never loaded from.
    const plain = await startTestServer({ database: db });
    servers.push(plain);
    const socket = await openClient(plain);
    expect(plain.fileReload).toBeNull();
    await rpc(socket, "cp.delete", { cpId: "CP-DOOMED" });
    expect(db.all("SELECT path FROM watched_scenario_files")).toHaveLength(0);
  });

  it("state.reset truncates them, including rows no live CP owns", async () => {
    // `state.reset` promises to truncate every simulator-owned table. The
    // discriminating row is an orphan: reset removes the live charge points
    // first, and `cp.delete`'s cascade would clear anything they still owned.
    const dir = tempDir();
    const file = writeFile(dir, "s.json", scenario("kept", 11));
    const db = BunSqliteDatabase.open(path.join(dir, "state.sqlite"));
    databases.push(db);

    const watching = await startWatchingServer(new TestWatchBackend(), db);
    const firstSocket = await openClient(watching);
    await rpc(firstSocket, "cp.create", {
      cpId: "CP-RESETME",
      wsUrl: csmsUrl(),
      connectors: 1,
    });
    await rpc(
      firstSocket,
      "load_scenario",
      { connector: 1, file },
      "CP-RESETME",
    );
    firstSocket.disconnect();
    await watching.close();
    servers.pop();

    // Left behind by an earlier run whose charge point is long gone.
    rememberWatchedScenarioFile(db, "CP-VANISHED", 1, "ghost", file);
    expect(db.all("SELECT path FROM watched_scenario_files")).toHaveLength(2);

    const plain = await startTestServer({ database: db });
    servers.push(plain);
    const socket = await openClient(plain);
    expect(plain.fileReload).toBeNull();
    await rpc(socket, "state.reset", {});
    expect(db.all("SELECT path FROM watched_scenario_files")).toHaveLength(0);
  });
});
