import { afterEach, describe, expect, it } from "bun:test";
import * as fs from "fs";
import * as path from "path";

import {
  cleanup,
  TestWatchBackend,
  autoStartScenario,
  createConnectedCp,
  csmsUrl,
  loadedDelaySeconds,
  openClient,
  rpc,
  runnableScenario,
  scenario,
  startWatchingServer,
  tempDir,
  waitFor,
  writeFile,
} from "./kit";

afterEach(cleanup);

describe("run_scenario_file registers even when the file auto-starts (#314)", () => {
  it("watches a connect-triggered scenario the load already started", async () => {
    // `loadScenario` runs the auto-start gate, so on an Available charge point
    // the run is already in flight before the explicit start. That start used
    // to throw "already running" and fail the RPC, leaving the scenario loaded
    // and running but unwatched.
    const dir = tempDir();
    const file = writeFile(dir, "s.json", autoStartScenario("auto-run", 30));
    const backend = new TestWatchBackend();
    const server = await startWatchingServer(backend);
    const socket = await openClient(server);
    await createConnectedCp(server, socket, "CP-AUTO");
    const service = server.registry.get("CP-AUTO");
    if (!service) throw new Error("CP-AUTO missing");
    // `cp.create` seeds "Essential CP Behavior", which auto-starts on connect
    // and then owns the connector's auto-start slot (both the active-executor
    // gate and the dedup key). Clear it, so the gate actually reaches the file
    // under test — otherwise this test would prove nothing.
    for (const loaded of service.listScenarios(1)) {
      service.removeScenario(1, loaded.scenarioId);
    }

    const started = await rpc(
      socket,
      "run_scenario_file",
      { connector: 1, file },
      "CP-AUTO",
    );
    expect(started.scenarioId).toBe("auto-run");
    expect(service.isScenarioRunning("auto-run")).toBe(true);
    expect(server.fileReload?.watchedPaths()).toContain(file);
  });
});

describe("run_scenario_file runs what it was given, with what it was given (#314)", () => {
  it("honours strict on a file the auto-start gate would have started", async () => {
    // The regression this pins: with the gate left on, the load started the
    // scenario itself and the explicit start had nothing to do, so `strict`
    // went missing and the call reported success for a run it never began.
    const dir = tempDir();
    const file = writeFile(
      dir,
      "s.json",
      autoStartScenario("strict-run", 0.05),
    );
    const backend = new TestWatchBackend();
    const server = await startWatchingServer(backend);
    const socket = await openClient(server);
    await createConnectedCp(server, socket, "CP-STRICT");
    const service = server.registry.get("CP-STRICT");
    if (!service) throw new Error("CP-STRICT missing");
    // Clear the seeded default so the auto-start gate would reach this file —
    // otherwise the gate never fires and the test proves nothing.
    for (const loaded of service.listScenarios(1)) {
      service.removeScenario(1, loaded.scenarioId);
    }

    await rpc(
      socket,
      "run_scenario_file",
      { connector: 1, file, strict: true },
      "CP-STRICT",
    );
    await waitFor(
      () => service.getScenarioRunResult("strict-run") !== null,
      "the run to be recorded",
    );
    expect(service.getScenarioRunResult("strict-run")?.strict).toBe(true);
    expect(server.fileReload?.watchedPaths()).toContain(file);
  });

  it("refuses a scenario id that was already running before the call", async () => {
    // A wrong error beats a wrong success: reporting ok while never executing
    // the file the caller handed over is not something a caller can detect.
    const dir = tempDir();
    const file = writeFile(dir, "s.json", autoStartScenario("busy-run", 30));
    const backend = new TestWatchBackend();
    const server = await startWatchingServer(backend);
    const socket = await openClient(server);
    await createConnectedCp(server, socket, "CP-BUSY");
    const service = server.registry.get("CP-BUSY");
    if (!service) throw new Error("CP-BUSY missing");
    for (const loaded of service.listScenarios(1)) {
      service.removeScenario(1, loaded.scenarioId);
    }

    await rpc(socket, "run_scenario_file", { connector: 1, file }, "CP-BUSY");
    expect(service.isScenarioRunning("busy-run")).toBe(true);

    // A second call, same id, while the first run is still in flight.
    await expect(
      rpc(socket, "run_scenario_file", { connector: 1, file }, "CP-BUSY"),
    ).rejects.toThrow(/run_scenario_file failed/);
  });
});

describe("the RPCs hand the watcher the text they loaded (#314)", () => {
  it("passes loadedText from load_scenario and run_scenario_file, and keeps it off the wire", async () => {
    // The window between the handler's read and the registration has no
    // injection point, so this pins the plumbing directly: whatever the handler
    // parsed is what the watcher's baseline must be. Re-reading the file inside
    // `registerScenarioFile` is what made a write in that window permanent.
    const dir = tempDir();
    const loadFile = writeFile(dir, "load.json", scenario("plumb-load", 11));
    const runFile = writeFile(
      dir,
      "run.json",
      runnableScenario("plumb-run", 12),
    );
    const loadText = fs.readFileSync(loadFile, "utf-8");
    const runText = fs.readFileSync(runFile, "utf-8");
    const backend = new TestWatchBackend();
    const server = await startWatchingServer(backend);
    const socket = await openClient(server);
    await rpc(socket, "cp.create", {
      cpId: "CP-PLUMB",
      wsUrl: csmsUrl(),
      connectors: 1,
    });

    const manager = server.fileReload;
    if (!manager) throw new Error("expected a --watch server");
    const seen: Array<{ scenarioId: string; loadedText?: string | null }> = [];
    const real = manager.registerScenarioFile.bind(manager);
    manager.registerScenarioFile = (registration) => {
      seen.push(registration);
      real(registration);
    };

    await rpc(
      socket,
      "load_scenario",
      { connector: 1, file: loadFile },
      "CP-PLUMB",
    );
    expect(seen.at(-1)?.scenarioId).toBe("plumb-load");
    expect(seen.at(-1)?.loadedText).toBe(loadText);

    const started = await rpc(
      socket,
      "run_scenario_file",
      { connector: 1, file: runFile },
      "CP-PLUMB",
    );
    expect(seen.at(-1)?.scenarioId).toBe("plumb-run");
    expect(seen.at(-1)?.loadedText).toBe(runText);
    // The result shape is exactly what the interface documents. `sourceText`
    // is handed over through a callback and is never a field on it, so no
    // dispatcher — socket.io or standalone JSON — can forget to strip it.
    expect(started).toEqual({ scenarioId: "plumb-run" });
  });
});

describe("a failed run_scenario_file leaves nothing behind (#314)", () => {
  it("refuses a definition that cannot run with the reason, before it installs anything", async () => {
    const dir = tempDir();
    const server = await startWatchingServer(new TestWatchBackend());
    const socket = await openClient(server);
    await rpc(socket, "cp.create", {
      cpId: "CP-NORUN",
      wsUrl: csmsUrl(),
      connectors: 1,
    });
    // No start node.
    const file = writeFile(dir, "norun.json", scenario("norun", 1));
    await expect(
      rpc(socket, "run_scenario_file", { connector: 1, file }, "CP-NORUN"),
    ).rejects.toThrow(/invalid_params.*cannot run: missingStart/);
    const loaded = await rpc(
      socket,
      "list_scenarios",
      { connector: 1 },
      "CP-NORUN",
    );
    expect(JSON.stringify(loaded)).not.toContain("norun");
  });

  it("refuses an already-running id before it installs anything", async () => {
    // `runScenario` has always thrown on an id already running, but
    // `loadScenario` had replaced and persisted the definition first — and the
    // dispatcher registers the new source file only after the call *succeeds*.
    // So a failed request left the second file's definition live behind the
    // first file's watch, and the next edit to that stale file silently
    // overwrote it. No partial state to compensate for now: the id is refused
    // before anything is touched.
    const dir = tempDir();
    const running = writeFile(dir, "a.json", runnableScenario("clash", 30));
    const other = writeFile(dir, "b.json", runnableScenario("clash", 31));
    const backend = new TestWatchBackend();
    const server = await startWatchingServer(backend);
    const socket = await openClient(server);
    await createConnectedCp(server, socket, "CP-CLASH");
    await rpc(
      socket,
      "run_scenario_file",
      { connector: 1, file: running },
      "CP-CLASH",
    );
    const service = server.registry.get("CP-CLASH");
    if (!service) throw new Error("CP-CLASH missing");
    expect(service.isScenarioRunning("clash")).toBe(true);
    expect(server.fileReload?.watchedPaths()).toEqual([path.resolve(running)]);

    // The same id, from a different file, while the first is still running.
    await expect(
      rpc(
        socket,
        "run_scenario_file",
        { connector: 1, file: other },
        "CP-CLASH",
      ),
      // The rpc layer maps a facade throw to a generic `internal` error, so the
      // rejection itself is not the discriminating assertion — the three state
      // checks below are. Under the bug this call also rejected, having already
      // replaced and persisted the definition.
    ).rejects.toThrow();

    // Nothing moved: the definition is still the one that is running, and the
    // watch is still on the file it came from.
    expect(loadedDelaySeconds(server, "CP-CLASH", "clash")).toBe(30);
    expect(server.fileReload?.watchedPaths()).toEqual([path.resolve(running)]);

    // And the second file is inert — under the bug it owned the definition
    // while this watch pointed at the first file.
    backend.save(other, runnableScenario("clash", 32));
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(loadedDelaySeconds(server, "CP-CLASH", "clash")).toBe(30);
  });
});
