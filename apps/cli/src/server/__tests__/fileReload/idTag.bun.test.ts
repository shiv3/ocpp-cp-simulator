import { afterEach, describe, expect, it } from "bun:test";
import * as fs from "fs";
import * as path from "path";
import { BunSqliteDatabase } from "@ocpp-cp-simulator/core/cp/infrastructure/persistence/BunSqliteDatabase";

import { startTestServer } from "../socketHarness";
import {
  cleanup,
  TestWatchBackend,
  closeSession,
  collectReloadEvents,
  createConnectedCp,
  csmsUrl,
  databases,
  drawnTag,
  loadedDelay,
  openClient,
  openSession,
  rpc,
  scenario,
  servers,
  startWatchingServer,
  tempDir,
  waitFor,
  writeFile,
} from "./kit";

afterEach(cleanup);

describe("--watch reloads an idTag file (#314)", () => {
  it("re-reads the pool a charge point was created from and applies it live", async () => {
    const dir = tempDir();
    const file = writeFile(dir, "tags.json", JSON.stringify(["BEFORE"]));
    const backend = new TestWatchBackend();
    const server = await startWatchingServer(backend);
    const socket = await openClient(server);
    const events = collectReloadEvents(socket);
    await rpc(socket, "events.subscribe", { scope: "file-reload" });

    // Created over the control plane, exactly as an operator or agent would:
    // the path has to survive parseCreateBody, the facade's toInitOptions and
    // the registry before anything can watch it.
    await createConnectedCp(server, socket, "CP-WATCH", {
      idTagPool: { file },
    });
    expect(server.registry.get("CP-WATCH")?.getInit().idTagFile).toBe(file);
    expect(backend.watchedDirectories()).toContain(dir);
    expect(await drawnTag(server, "CP-WATCH")).toBe("BEFORE");

    backend.save(file, JSON.stringify(["AFTER"]));
    await waitFor(() => events.length > 0, "a file-reload event");

    expect(events[0]).toMatchObject({
      kind: "file-reload",
      event: "file-reloaded",
      target: "id-tags",
      cpId: "CP-WATCH",
      outcome: "applied",
      error: null,
    });
    expect(await drawnTag(server, "CP-WATCH")).toBe("AFTER");
  });

  it("keeps the previous pool when the edited file no longer parses", async () => {
    const dir = tempDir();
    const file = writeFile(dir, "tags.json", JSON.stringify(["GOOD"]));
    const backend = new TestWatchBackend();
    const server = await startWatchingServer(backend);
    const socket = await openClient(server);
    const events = collectReloadEvents(socket);
    await rpc(socket, "events.subscribe", { scope: "file-reload" });
    await createConnectedCp(server, socket, "CP-BAD", {
      idTagPool: { file },
    });

    backend.save(file, "{ this is not json");
    await waitFor(() => events.length > 0, "a rejection event");
    expect(events[0]?.outcome).toBe("rejected");
    expect(events[0]?.error).toContain("not valid JSON");
    // The point of the guard: a half-saved file must not empty the pool.
    expect(await drawnTag(server, "CP-BAD")).toBe("GOOD");

    // A file that parses but breaks the create-time rules is refused the same
    // way — the reload path must not be a looser second gate.
    backend.save(file, JSON.stringify([""]));
    await waitFor(() => events.length > 1, "a second rejection");
    expect(events[1]?.outcome).toBe("rejected");
    expect(await drawnTag(server, "CP-BAD")).toBe("GOOD");

    backend.save(file, JSON.stringify(["RECOVERED"]));
    await waitFor(() => events.length > 2, "recovery");
    expect(events[2]?.outcome).toBe("applied");
    expect(await drawnTag(server, "CP-BAD")).toBe("RECOVERED");
  });

  it("reloads every charge point sharing one file", async () => {
    const dir = tempDir();
    const file = writeFile(dir, "fleet.json", JSON.stringify(["T1"]));
    const backend = new TestWatchBackend();
    const server = await startWatchingServer(backend);
    const socket = await openClient(server);
    const events = collectReloadEvents(socket);
    await rpc(socket, "events.subscribe", { scope: "file-reload" });
    for (const cpId of ["CP-A", "CP-B"]) {
      await createConnectedCp(server, socket, cpId, { idTagPool: { file } });
    }

    backend.save(file, JSON.stringify(["T2"]));
    await waitFor(() => events.length >= 2, "both charge points to reload");
    expect(await drawnTag(server, "CP-A")).toBe("T2");
    expect(await drawnTag(server, "CP-B")).toBe("T2");
  });

  it("re-judges the old bytes after a partly-applied reload", async () => {
    // Partial failure across a set is not the same as failure, and the boolean
    // `applyIdTags` returns cannot express it: the loop keeps going after a
    // throw, so `false` means *somewhere between none and all of them changed*.
    // The watch path treated it as "nothing changed" and left the previous
    // bytes cached as the baseline — so an operator restoring the file to those
    // bytes hit the unchanged early-out and the charge points that had already
    // moved were never rolled back, their live and persisted pools disagreeing
    // with the file indefinitely.
    //
    // The revert is the discriminator on purpose: a *forward* edit differs from
    // the stale baseline and would be re-read either way, so it proves nothing.
    const dir = tempDir();
    const file = writeFile(dir, "partial.json", JSON.stringify(["T1"]));
    const backend = new TestWatchBackend();
    const server = await startWatchingServer(backend);
    const socket = await openClient(server);
    const events = collectReloadEvents(socket);
    await rpc(socket, "events.subscribe", { scope: "file-reload" });
    for (const cpId of ["CP-PARTIAL-A", "CP-PARTIAL-B"]) {
      await createConnectedCp(server, socket, cpId, { idTagPool: { file } });
    }

    // One charge point's persist fails while the other's succeeds — the shape
    // the audit of this half missed, because it checked one iteration rather
    // than the loop over them.
    const registry = server.registry as unknown as {
      applyIdTagReload: (cpId: string, tags: readonly string[]) => boolean;
    };
    const realApply = registry.applyIdTagReload.bind(server.registry);
    let failB = true;
    registry.applyIdTagReload = (cpId, tags) => {
      if (cpId === "CP-PARTIAL-B" && failB) {
        throw new Error("simulated persistence failure");
      }
      return realApply(cpId, tags);
    };

    backend.save(file, JSON.stringify(["T2"]));
    await waitFor(() => events.length >= 2, "both charge points to report");
    // Genuinely partial: one moved, one did not.
    expect(server.registry.get("CP-PARTIAL-A")?.getInit().idTags).toEqual([
      "T2",
    ]);
    expect(server.registry.get("CP-PARTIAL-B")?.getInit().idTags).toEqual([
      "T1",
    ]);

    // The operator puts the file back the way it was. With the baseline still
    // claiming those bytes this is discarded as unchanged and nothing happens;
    // with it dropped, the revert is a change and reaches everyone.
    failB = false;
    const before = events.length;
    backend.save(file, JSON.stringify(["T1"]));
    await waitFor(
      () => events.length > before,
      "the reverted bytes to be judged afresh",
    );
    await waitFor(
      () => server.registry.get("CP-PARTIAL-A")?.getInit().idTags?.[0] === "T1",
      "the charge point that had moved to be brought back",
    );
    expect(server.registry.get("CP-PARTIAL-B")?.getInit().idTags).toEqual([
      "T1",
    ]);
  });

  it("keeps applying to the rest after one charge point throws", async () => {
    // The premise the previous test rests on, pinned separately: the apply loop
    // continues past a failure. If it stopped at the first, `false` really
    // would mean "nothing after this point changed" and the partial case would
    // be much narrower — so this is the assertion that says the aggregate
    // boolean is hiding a mixture rather than a prefix.
    const dir = tempDir();
    const file = writeFile(dir, "keepgoing.json", JSON.stringify(["K1"]));
    const backend = new TestWatchBackend();
    const server = await startWatchingServer(backend);
    const socket = await openClient(server);
    const events = collectReloadEvents(socket);
    await rpc(socket, "events.subscribe", { scope: "file-reload" });
    for (const cpId of ["CP-KEEP-A", "CP-KEEP-B"]) {
      await createConnectedCp(server, socket, cpId, { idTagPool: { file } });
    }

    // The *first* charge point in registry order is the one that throws.
    const registry = server.registry as unknown as {
      applyIdTagReload: (cpId: string, tags: readonly string[]) => boolean;
    };
    const realApply = registry.applyIdTagReload.bind(server.registry);
    registry.applyIdTagReload = (cpId, tags) => {
      if (cpId === "CP-KEEP-A")
        throw new Error("simulated persistence failure");
      return realApply(cpId, tags);
    };

    backend.save(file, JSON.stringify(["K2"]));
    await waitFor(() => events.length >= 2, "both charge points to report");
    expect(server.registry.get("CP-KEEP-A")?.getInit().idTags).toEqual(["K1"]);
    // Reached despite the earlier throw.
    expect(server.registry.get("CP-KEEP-B")?.getInit().idTags).toEqual(["K2"]);
  });

  it("stops watching a file once the charge point behind it is gone", async () => {
    const dir = tempDir();
    const file = writeFile(dir, "tags.json", JSON.stringify(["X"]));
    const backend = new TestWatchBackend();
    const server = await startWatchingServer(backend);
    const socket = await openClient(server);
    await rpc(socket, "cp.create", {
      cpId: "CP-GONE",
      wsUrl: csmsUrl(),
      connectors: 1,
      idTagPool: { file },
    });
    expect(server.fileReload?.watchedPaths()).toEqual([file]);

    await rpc(socket, "cp.delete", { cpId: "CP-GONE" });
    expect(server.fileReload?.watchedPaths()).toEqual([]);
    expect(backend.watchedDirectories()).not.toContain(dir);
  });
});

describe("the idTag file path survives a daemon restart (#314)", () => {
  it("comes back from --state-db and is watched again", async () => {
    // The half-feature this guards against: the tags persist, the path does
    // not, and a restarted `--watch` daemon holds a frozen snapshot of a file
    // it believes it is watching.
    const dir = tempDir();
    const file = writeFile(dir, "tags.json", JSON.stringify(["P1"]));
    const dbPath = path.join(dir, "state.sqlite");

    const firstDb = BunSqliteDatabase.open(dbPath);
    databases.push(firstDb);
    const first = await startWatchingServer(new TestWatchBackend(), firstDb);
    const firstSocket = await openClient(first);
    await rpc(firstSocket, "cp.create", {
      cpId: "CP-PERSIST",
      wsUrl: csmsUrl(),
      connectors: 1,
      idTagPool: { file },
    });
    firstSocket.disconnect();
    await first.close();
    servers.pop();
    firstDb.close();
    databases.pop();

    const backend = new TestWatchBackend();
    const secondDb = BunSqliteDatabase.open(dbPath);
    databases.push(secondDb);
    const second = await startWatchingServer(backend, secondDb);
    expect(second.restored).toContain("CP-PERSIST");
    expect(second.registry.get("CP-PERSIST")?.getInit().idTagFile).toBe(file);
    expect(second.fileReload?.watchedPaths()).toEqual([file]);

    backend.save(file, JSON.stringify(["P2"]));
    await waitFor(
      () => second.registry.get("CP-PERSIST")?.getInit().idTags?.[0] === "P2",
      "the restored charge point to pick up the edit",
    );
  });
});

describe("--watch never mutates a charge point mid-transaction (#314)", () => {
  it("holds a scenario reload until the open transaction ends", async () => {
    const dir = tempDir();
    const file = writeFile(dir, "s.json", scenario("watched-scenario", 1_000));
    const backend = new TestWatchBackend();
    const server = await startWatchingServer(backend);
    const socket = await openClient(server);
    const events = collectReloadEvents(socket);
    await rpc(socket, "events.subscribe", { scope: "file-reload" });
    await createConnectedCp(server, socket, "CP-TX");
    await rpc(socket, "load_scenario", { connector: 1, file }, "CP-TX");
    expect(server.fileReload?.watchedPaths()).toContain(file);

    const service = server.registry.get("CP-TX");
    if (!service) throw new Error("CP-TX missing");
    // Guard the guard: without a genuinely open transaction the deferral
    // assertion below would pass for the wrong reason.
    expect(await openSession(server, "CP-TX", "TAG-TX")).toBe("TAG-TX");
    expect(service.hasOpenTransaction(1)).toBe(true);

    backend.save(file, scenario("ignored-id", 2_222));
    await waitFor(() => events.length > 0, "a deferral event");
    expect(events[0]).toMatchObject({
      target: "scenario",
      outcome: "deferred",
      cpId: "CP-TX",
      connectorId: 1,
      scenarioId: "watched-scenario",
    });
    // Nothing moved: the definition the connector holds is still the old one.
    expect(loadedDelay(server, "CP-TX", "watched-scenario")).toBe(1_000);

    await closeSession(server, "CP-TX");
    await waitFor(
      () => events.some((e) => e.outcome === "applied"),
      "the held reload to land",
    );
    expect(service.hasOpenTransaction(1)).toBe(false);
    expect(loadedDelay(server, "CP-TX", "watched-scenario")).toBe(2_222);
    // The edited file's own `id` is ignored: a reload replaces the scenario it
    // was loaded as, it never loads a second one alongside it.
    const ids = service.listScenarios(1).map((s) => s.scenarioId);
    expect(ids).toContain("watched-scenario");
    expect(ids).not.toContain("ignored-id");
  });

  it("applies a scenario reload immediately when nothing is in flight", async () => {
    const dir = tempDir();
    const file = writeFile(dir, "s.json", scenario("idle-scenario", 10));
    const backend = new TestWatchBackend();
    const server = await startWatchingServer(backend);
    const socket = await openClient(server);
    const events = collectReloadEvents(socket);
    await rpc(socket, "events.subscribe", { scope: "file-reload" });
    await rpc(socket, "cp.create", {
      cpId: "CP-IDLE",
      wsUrl: csmsUrl(),
      connectors: 1,
    });
    await rpc(socket, "load_scenario", { connector: 1, file }, "CP-IDLE");

    backend.save(file, scenario("idle-scenario", 4_444));
    await waitFor(() => events.length > 0, "an applied event");
    expect(events[0]?.outcome).toBe("applied");
    expect(loadedDelay(server, "CP-IDLE", "idle-scenario")).toBe(4_444);
  });

  it("leaves a malformed scenario edit with the previous definition in place", async () => {
    const dir = tempDir();
    const file = writeFile(dir, "s.json", scenario("keep-me", 77));
    const backend = new TestWatchBackend();
    const server = await startWatchingServer(backend);
    const socket = await openClient(server);
    const events = collectReloadEvents(socket);
    await rpc(socket, "events.subscribe", { scope: "file-reload" });
    await rpc(socket, "cp.create", {
      cpId: "CP-BADSCEN",
      wsUrl: csmsUrl(),
      connectors: 1,
    });
    await rpc(socket, "load_scenario", { connector: 1, file }, "CP-BADSCEN");

    backend.save(file, '{"id":"keep-me","nodes":');
    await waitFor(() => events.length > 0, "a rejection event");
    expect(events[0]?.outcome).toBe("rejected");
    expect(loadedDelay(server, "CP-BADSCEN", "keep-me")).toBe(77);
  });
});

describe("without --watch nothing is re-read (#314)", () => {
  it("keeps the pool and the scenario a plain daemon loaded", async () => {
    const dir = tempDir();
    const tags = writeFile(dir, "tags.json", JSON.stringify(["ONLY"]));
    const scenarioFile = writeFile(dir, "s.json", scenario("static", 55));
    // No `watch` option: this is the default daemon.
    const server = await startTestServer();
    servers.push(server);
    const socket = await openClient(server);
    const events = collectReloadEvents(socket);
    await createConnectedCp(server, socket, "CP-NOWATCH", {
      idTagPool: { file: tags },
    });
    await rpc(
      socket,
      "load_scenario",
      { connector: 1, file: scenarioFile },
      "CP-NOWATCH",
    );
    expect(server.fileReload).toBeNull();

    fs.writeFileSync(tags, JSON.stringify(["CHANGED"]));
    fs.writeFileSync(scenarioFile, scenario("static", 9_999));
    await new Promise((resolve) => setTimeout(resolve, 150));

    expect(events).toHaveLength(0);
    expect(await drawnTag(server, "CP-NOWATCH")).toBe("ONLY");
    expect(loadedDelay(server, "CP-NOWATCH", "static")).toBe(55);
  });
});

describe("a relative idTagPool.file is stored resolved (#314)", () => {
  it("persists and watches the absolute path, not the caller's CWD-relative one", async () => {
    // A daemon restarted from another directory would otherwise re-resolve the
    // stored string against the new CWD and watch the wrong file, or nothing.
    const dir = tempDir();
    const file = writeFile(dir, "tags.json", JSON.stringify(["REL"]));
    const relative = path.relative(process.cwd(), file);
    expect(path.isAbsolute(relative)).toBe(false);

    const dbPath = path.join(dir, "state.sqlite");
    const database = BunSqliteDatabase.open(dbPath);
    databases.push(database);
    const server = await startWatchingServer(new TestWatchBackend(), database);
    const socket = await openClient(server);
    await rpc(socket, "cp.create", {
      cpId: "CP-REL",
      wsUrl: csmsUrl(),
      connectors: 1,
      idTagPool: { file: relative },
    });

    expect(server.registry.get("CP-REL")?.getInit().idTagFile).toBe(file);
    const rows = database.all<{ id_tag_file: string | null }>(
      "SELECT id_tag_file FROM charge_points WHERE cp_id = ?",
      ["CP-REL"],
    );
    expect(rows[0]?.id_tag_file).toBe(file);
    expect(server.fileReload?.watchedPaths()).toEqual([file]);
  });
});

describe("an idTag file edited before the watch existed is still caught (#314)", () => {
  it("reads the baseline after the watch, not before it", async () => {
    // The scenario path closed this window in an earlier round; the idTag path
    // had the same read-then-watch ordering. A save landing in between produces
    // no event — nothing is looking — and the cached text is the pre-edit copy,
    // so the reconcile compares the old file against the pool it came from,
    // finds them equal, and leaves the charge point stale.
    const dir = tempDir();
    const file = writeFile(dir, "tags.json", JSON.stringify(["BEFORE-WATCH"]));
    const backend = new TestWatchBackend();
    backend.onWatch = (watched) => {
      if (watched !== dir) return;
      backend.onWatch = null;
      // Written as the watch is opened: after the create-time read that gave
      // the charge point its pool, before anything can observe the change.
      fs.writeFileSync(file, JSON.stringify(["AFTER-WATCH"]));
    };
    const server = await startWatchingServer(backend);
    const socket = await openClient(server);
    await rpc(socket, "cp.create", {
      cpId: "CP-EARLY",
      wsUrl: csmsUrl(),
      connectors: 1,
      idTagPool: { file },
    });

    await waitFor(
      () =>
        server.registry.get("CP-EARLY")?.getInit().idTags?.[0] ===
        "AFTER-WATCH",
      "the edit made while the watch was being established to be reconciled",
    );
  });
});

describe("cp.update to a different idTag file is reconciled (#314)", () => {
  it("does not treat the charge point as already checked against the new path", async () => {
    // The reconcile marker was keyed by charge point alone. `cp.update` deletes
    // and re-adds without an intervening sync, so the *new* path was filtered
    // out as "already reconciled" and its bytes became the baseline unapplied.
    const dir = tempDir();
    const first = writeFile(dir, "first.json", JSON.stringify(["FIRST"]));
    const second = writeFile(dir, "second.json", JSON.stringify(["SECOND"]));
    const backend = new TestWatchBackend();
    const server = await startWatchingServer(backend);
    const socket = await openClient(server);
    await rpc(socket, "cp.create", {
      cpId: "CP-SWAP",
      wsUrl: csmsUrl(),
      connectors: 1,
      idTagPool: { file: first },
    });
    expect(server.registry.get("CP-SWAP")?.getInit().idTags).toEqual(["FIRST"]);

    // The second file moves on as its watch is opened — after `parseCreateBody`
    // read it for the update, before anything can observe the change.
    backend.onWatch = (watched) => {
      if (watched !== dir) return;
      backend.onWatch = null;
      fs.writeFileSync(second, JSON.stringify(["SECOND-EDITED"]));
    };
    await rpc(socket, "cp.update", {
      cpId: "CP-SWAP",
      wsUrl: server.registry.get("CP-SWAP")?.getInit().wsUrl,
      connectors: 1,
      idTagPool: { file: second },
    });

    await waitFor(
      () =>
        server.registry.get("CP-SWAP")?.getInit().idTags?.[0] ===
        "SECOND-EDITED",
      "the swapped-in file to be reconciled against the charge point",
    );
  });
});

describe("a rejected idTag reload is rejected everywhere (#314)", () => {
  it("leaves the live pool alone when the write-back fails", async () => {
    // The event, the running daemon and the stored state have to agree. With
    // the live pool mutated first, a failing write reported `rejected` while
    // the new tags were in force — and a restart quietly reverted them.
    const dir = tempDir();
    const file = writeFile(dir, "tags.json", JSON.stringify(["KEEP"]));
    const dbPath = path.join(dir, "state.sqlite");
    const database = BunSqliteDatabase.open(dbPath);
    const backend = new TestWatchBackend();
    const server = await startWatchingServer(backend, database);
    const socket = await openClient(server);
    const events = collectReloadEvents(socket);
    await rpc(socket, "events.subscribe", { scope: "file-reload" });
    await createConnectedCp(server, socket, "CP-ATOMIC", {
      idTagPool: { file },
    });
    expect(await drawnTag(server, "CP-ATOMIC")).toBe("KEEP");

    database.close();
    backend.save(file, JSON.stringify(["NEVER-LANDED"]));
    await waitFor(() => events.length > 0, "a rejection event");
    expect(events[0]?.outcome).toBe("rejected");

    // Reported rejected, so it must actually be rejected: the charge point is
    // still drawing the pool it had.
    expect(server.registry.get("CP-ATOMIC")?.getInit().idTags).toEqual([
      "KEEP",
    ]);
    expect(await drawnTag(server, "CP-ATOMIC")).toBe("KEEP");
  });

  it("clears the baseline when a startup reconciliation could not be persisted", async () => {
    // The startup-reconciliation counterpart of the rule above. `idTagText` is
    // seeded with the file's current contents before the reconcile runs, so a
    // reconcile that could not be persisted must drop that cache — otherwise
    // the operator's next save of those same bytes is discarded as unchanged
    // and the database can never catch up.
    const dir = tempDir();
    const file = writeFile(dir, "tags.json", JSON.stringify(["BEFORE"]));
    const dbPath = path.join(dir, "state.sqlite");
    const database = BunSqliteDatabase.open(dbPath);
    const backend = new TestWatchBackend();
    const server = await startWatchingServer(backend, database);
    const socket = await openClient(server);
    const events = collectReloadEvents(socket);
    await rpc(socket, "events.subscribe", { scope: "file-reload" });

    // As the watch opens — after `parseCreateBody` read the file for the create,
    // and after the create row was written — the file moves on and the database
    // goes away. The reconcile that follows therefore has work to do and cannot
    // persist it.
    backend.onWatch = (watched) => {
      if (watched !== dir) return;
      backend.onWatch = null;
      fs.writeFileSync(file, JSON.stringify(["AFTER"]));
      database.close();
    };
    await rpc(socket, "cp.create", {
      cpId: "CP-RECONCILE-FAIL",
      wsUrl: csmsUrl(),
      connectors: 1,
      idTagPool: { file },
    });

    await waitFor(() => events.length > 0, "the reconcile to report a failure");
    expect(events[0]?.outcome).toBe("rejected");
    // Persist-first, so the live pool is untouched — the rejection is true.
    expect(server.registry.get("CP-RECONCILE-FAIL")?.getInit().idTags).toEqual([
      "BEFORE",
    ]);

    // The same bytes again must be judged afresh rather than discarded as
    // unchanged; without clearing the baseline this produces nothing at all.
    backend.save(file, JSON.stringify(["AFTER"]));
    await waitFor(
      () => events.length > 1,
      "the same bytes to be re-judged after the failed reconcile",
    );
  });
});
