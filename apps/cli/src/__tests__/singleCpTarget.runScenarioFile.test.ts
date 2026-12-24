import { afterEach, describe, expect, it, vi } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { CLIChargePointService } from "../service";
import { getSingleCpCommandOps } from "../singleCpTarget";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true });
});

function scenarioFile(nodes: unknown[]): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "single-cp-run-"));
  dirs.push(dir);
  const file = path.join(dir, "s.json");
  fs.writeFileSync(
    file,
    JSON.stringify({
      id: "s",
      name: "s",
      targetType: "connector",
      nodes,
      edges: [],
    }),
  );
  return file;
}

const START = {
  id: "start",
  type: "start",
  position: { x: 0, y: 0 },
  data: { label: "Start" },
};

function target(running = false) {
  const service = {
    isScenarioRunning: vi.fn(() => running),
    loadScenario: vi.fn(() => "s"),
    runScenario: vi.fn(),
  };
  return {
    service,
    ops: getSingleCpCommandOps(service as unknown as CLIChargePointService),
  };
}

// The daemon's rule (RegistryScenarioRuns.runScenarioFile): a refused call must
// not have replaced the installed definition.
describe("runScenarioFile on a single charge point", () => {
  it("refuses a definition that cannot run before it loads it", async () => {
    const { ops, service } = target();
    await expect(ops.runScenarioFile(1, scenarioFile([]))).rejects.toThrow(
      /cannot run/,
    );
    expect(service.loadScenario).not.toHaveBeenCalled();
  });

  it("refuses an id that is already running before it loads it", async () => {
    const { ops, service } = target(true);
    await expect(ops.runScenarioFile(1, scenarioFile([START]))).rejects.toThrow(
      "Scenario s is already running",
    );
    expect(service.loadScenario).not.toHaveBeenCalled();
  });

  it("loads and runs a definition that can run", async () => {
    const { ops, service } = target();
    await expect(
      ops.runScenarioFile(1, scenarioFile([START]), { strict: true }),
    ).resolves.toEqual({ scenarioId: "s" });
    expect(service.runScenario).toHaveBeenCalledWith(1, "s", { strict: true });
  });
});
