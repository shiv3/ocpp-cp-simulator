import { describe, it, expect } from "bun:test";
import { CLIChargePointService } from "../service";
import { BunSqliteDatabase as BunDb } from "@ocpp-cp-simulator/core/cp/infrastructure/persistence/BunSqliteDatabase";
import { parkingScenario } from "./parkingScenario";
import { testCpInit } from "./testCpInit";

/**
 * SCN-07/09: the daemon checks a scenario before it runs it, as the editor
 * does while it is drawn, and refuses one that cannot run as written.
 */
function newService(): CLIChargePointService {
  const db = BunDb.open(":memory:");
  return new CLIChargePointService(testCpInit({ cpId: "test-cp" }), db);
}

describe("scenario preflight on the daemon service", () => {
  it("refuses a run whose assertion misses a field its type requires", () => {
    const svc = newService();
    const def = {
      ...parkingScenario("preflight-assertion"),
      assertions: [
        // `status` instead of `targetStatus`: used to fail only at the end.
        { id: "a1", type: "state_transition" as const, status: "Charging" },
      ],
    };
    const id = svc.loadScenario(1, def);
    expect(() => svc.runScenario(1, id)).toThrow(
      /cannot run: assertion "a1": state_transition requires 'targetStatus'/,
    );
    expect(svc.getScenarioStatus(1, id)?.state ?? "idle").toBe("idle");
  });

  it("refuses a run without a start node", () => {
    const svc = newService();
    const base = parkingScenario("preflight-no-start");
    const def = {
      ...base,
      nodes: base.nodes.filter((n) => n.id !== "start-1"),
      edges: base.edges.filter((e) => e.source !== "start-1"),
    };
    const id = svc.loadScenario(1, def);
    expect(() => svc.runScenario(1, id)).toThrow(/cannot run: missingStart/);
  });

  it("runs a well-formed scenario as before", async () => {
    const svc = newService();
    const id = svc.loadScenario(1, parkingScenario("preflight-ok"));
    svc.runScenario(1, id);
    await svc.waitForScenarioArmed(id);
    svc.stopScenario(1, id);
  });
});
