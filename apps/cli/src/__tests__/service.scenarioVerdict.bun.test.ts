import { describe, it, expect } from "bun:test";
import { CLIChargePointService } from "../service";
import { BunSqliteDatabase as BunDb } from "@ocpp-cp-simulator/core/cp/infrastructure/persistence/BunSqliteDatabase";
import type {
  AssertionSpec,
  ScenarioDefinition,
} from "@ocpp-cp-simulator/core/cp/application/scenario/ScenarioTypes";
import { ScenarioNodeType } from "@ocpp-cp-simulator/core/cp/application/scenario/ScenarioTypes";
import { OCPPStatus } from "@ocpp-cp-simulator/core/cp/domain/types/OcppTypes";
import { testCpInit } from "./testCpInit";

/**
 * #179 Phase 2b: a scenario with no external waits, completing on its own
 * (start -> meterValue -> end) so it finishes without a live CSMS
 * connection. `sendMessage: false` mirrors ScenarioExecutor.context.test.ts's
 * completing-scenario fixture, keeping the run instant.
 */
function completingScenario(
  id: string,
  assertions?: AssertionSpec[],
): ScenarioDefinition {
  return {
    id,
    name: "Completing scenario",
    targetType: "connector",
    targetId: 1,
    nodes: [
      {
        id: "start-1",
        type: ScenarioNodeType.START,
        position: { x: 0, y: 0 },
        data: { label: "S" },
      },
      {
        id: "mv-1",
        type: ScenarioNodeType.METER_VALUE,
        position: { x: 0, y: 1 },
        data: { label: "MV", value: 100, sendMessage: false },
      },
      {
        id: "end-1",
        type: ScenarioNodeType.END,
        position: { x: 0, y: 2 },
        data: { label: "E" },
      },
    ],
    edges: [
      { id: "e1", source: "start-1", target: "mv-1" },
      { id: "e2", source: "mv-1", target: "end-1" },
    ],
    createdAt: "2026-07-13T00:00:00Z",
    updatedAt: "2026-07-13T00:00:00Z",
    ...(assertions ? { assertions } : {}),
  };
}

function newService(): CLIChargePointService {
  const db = BunDb.open(":memory:");
  return new CLIChargePointService(testCpInit({ cpId: "test-cp" }), db);
}

describe("#179 Phase 2b: declarative assertions + verdict + per-run transcript", () => {
  it("getScenarioRunResult is null before any run has finished", () => {
    const svc = newService();
    const id = svc.loadScenario(1, completingScenario("not-run-yet"));
    expect(svc.getScenarioRunResult(id)).toBeNull();
  });

  it("a scenario with no declared assertions produces a SKIPPED verdict (unchanged behavior)", async () => {
    const svc = newService();
    const id = svc.loadScenario(1, completingScenario("no-assertions"));
    svc.runScenario(1, id);
    await new Promise((r) => setTimeout(r, 200));

    const result = svc.getScenarioRunResult(id);
    expect(result).not.toBeNull();
    expect(result!.scenarioId).toBe(id);
    expect(result!.connectorId).toBe(1);
    expect(result!.verdict).toBe("SKIPPED");
    expect(result!.assertions).toEqual([]);
    // #179 Phase 3: the run result is now the full report.
    expect(result!.schemaVersion).toBe(1);
    expect(Array.isArray(result!.transcript)).toBe(true);
    expect(result!.initialState).toBeDefined();
    expect(result!.finalState).toBeDefined();
    expect(typeof result!.durationMs).toBe("number");
    expect(new Date(result!.startedAt).getTime()).toBeLessThanOrEqual(
      new Date(result!.endedAt).getTime(),
    );
  });

  it("an assertion deterministically satisfiable without a live CSMS produces PASS", async () => {
    const svc = newService();
    // This test never calls connect() -- the WebSocket never opens, so the
    // boot gate suppresses every outbound OCPP call and nothing hits the
    // wire. An ocpp_absent assertion for any action is therefore
    // deterministically satisfiable, giving a real end-to-end PASS through
    // the actual service (not a synthetic frame fixture).
    const id = svc.loadScenario(
      1,
      completingScenario("pass-assertion", [
        { id: "no-reset", type: "ocpp_absent", action: "Reset" },
      ]),
    );
    svc.runScenario(1, id);
    await new Promise((r) => setTimeout(r, 200));

    const result = svc.getScenarioRunResult(id);
    expect(result).not.toBeNull();
    expect(result!.verdict).toBe("PASS");
    expect(result!.assertions).toHaveLength(1);
    expect(result!.assertions[0]).toMatchObject({
      id: "no-reset",
      type: "ocpp_absent",
      status: "passed",
    });
  });

  it("an assertion requiring wire traffic that never happens (no live CSMS) produces FAIL", async () => {
    const svc = newService();
    const id = svc.loadScenario(
      1,
      completingScenario("fail-assertion", [
        { id: "boot-sent", type: "ocpp_sent", action: "BootNotification" },
      ]),
    );
    svc.runScenario(1, id);
    await new Promise((r) => setTimeout(r, 200));

    const result = svc.getScenarioRunResult(id);
    expect(result).not.toBeNull();
    expect(result!.verdict).toBe("FAIL");
    expect(result!.assertions).toHaveLength(1);
    expect(result!.assertions[0].status).toBe("failed");
  });

  it("resolves a specific runId, and returns null for a mismatched one", async () => {
    const svc = newService();
    const id = svc.loadScenario(1, completingScenario("runid-lookup"));

    let startedRunId: string | undefined;
    svc.onEvent((ev) => {
      if (ev.event === "scenario_started") startedRunId = ev.data.runId;
    });
    svc.runScenario(1, id);
    await new Promise((r) => setTimeout(r, 200));

    expect(typeof startedRunId).toBe("string");
    // Narrow startedRunId to `string` (a `typeof` check inside `expect()`
    // doesn't narrow for TS control-flow analysis) so it type-checks
    // against ScenarioRunResult['runId'] below.
    if (!startedRunId) throw new Error("scenario_started never fired");
    const byRunId = svc.getScenarioRunResult(id, startedRunId);
    expect(byRunId).not.toBeNull();
    expect(byRunId!.runId).toBe(startedRunId);
    // Omitting runId resolves the same (latest) result.
    expect(svc.getScenarioRunResult(id)!.runId).toBe(startedRunId);
    // A runId that doesn't belong to this scenario resolves to null, not a
    // stale/foreign result.
    expect(svc.getScenarioRunResult(id, "not-a-real-run-id")).toBeNull();
  });
});

describe("#179 Phase 4: scenario_reset", () => {
  function connector1(svc: CLIChargePointService) {
    return svc.getStatus().connectors.find((c) => c.id === 1)!;
  }

  it("returns the target connector to a clean baseline", () => {
    const svc = newService();
    const id = svc.loadScenario(1, completingScenario("reset-me"));

    // Dirty the connector: Charging + a non-zero meter.
    svc.updateConnectorStatus(1, OCPPStatus.Charging);
    svc.setMeterValue(1, 500);
    const before = connector1(svc);
    expect(before.status).toBe("Charging");
    expect(before.meterValue).toBe(500);

    svc.resetScenario(1, id);

    const after = connector1(svc);
    expect(after.status).toBe("Available");
    expect(after.meterValue).toBe(0);
    expect(after.transactionId).toBeNull();
  });

  it("is a no-op-safe call when nothing is running or dirty", () => {
    const svc = newService();
    const id = svc.loadScenario(1, completingScenario("reset-idle"));
    // Should not throw even though no run happened and the connector is clean.
    expect(() => svc.resetScenario(1, id)).not.toThrow();
    expect(connector1(svc).status).toBe("Available");
  });
});

describe("Verdict severity axes + strict mode", () => {
  it("a failing warning-severity assertion in non-strict mode produces PASS verdict + WARNING compatibilityVerdict", async () => {
    const svc = newService();
    // A scenario with a warning-severity assertion that will fail (no BootNotification sent).
    const id = svc.loadScenario(
      1,
      completingScenario("warning-fails-nonstrict", [
        {
          id: "boot-warning",
          type: "ocpp_sent",
          action: "BootNotification",
          severity: "warning",
        },
      ]),
    );
    svc.runScenario(1, id);
    await new Promise((r) => setTimeout(r, 200));

    const result = svc.getScenarioRunResult(id);
    expect(result).not.toBeNull();
    expect(result!.verdict).toBe("PASS");
    expect(result!.conformanceVerdict).toBe("SKIPPED");
    expect(result!.compatibilityVerdict).toBe("WARNING");
    expect(result!.strict).toBe(false);
    expect(result!.assertions).toHaveLength(1);
    expect(result!.assertions[0]).toMatchObject({
      id: "boot-warning",
      severity: "warning",
      status: "failed",
    });
  });

  it("a failing warning-severity assertion with strict: true produces FAIL verdict + FAIL compatibilityVerdict", async () => {
    const svc = newService();
    const id = svc.loadScenario(
      1,
      completingScenario("warning-fails-strict", [
        {
          id: "boot-warning",
          type: "ocpp_sent",
          action: "BootNotification",
          severity: "warning",
        },
      ]),
    );
    svc.runScenario(1, id, { strict: true });
    await new Promise((r) => setTimeout(r, 200));

    const result = svc.getScenarioRunResult(id);
    expect(result).not.toBeNull();
    expect(result!.verdict).toBe("FAIL");
    expect(result!.conformanceVerdict).toBe("SKIPPED");
    expect(result!.compatibilityVerdict).toBe("FAIL");
    expect(result!.strict).toBe(true);
  });

  it("the validateResponses run option reaches the report (#1167)", async () => {
    const svc = newService();
    const id = svc.loadScenario(1, completingScenario("resp-validation"));
    svc.runScenario(1, id, { validateResponses: "failing" });
    await new Promise((r) => setTimeout(r, 200));
    expect(svc.getScenarioRunResult(id)!.responseValidation).toEqual({
      mode: "failing",
      checked: 0,
      unmatched: 0,
      violations: [],
    });

    const defaulted = svc.loadScenario(1, completingScenario("resp-default"));
    svc.runScenario(1, defaulted);
    await new Promise((r) => setTimeout(r, 200));
    expect(svc.getScenarioRunResult(defaulted)!.responseValidation?.mode).toBe(
      "report",
    );
  });

  it("a scenario definition with strictCompatibility: true applies the strict mode default", async () => {
    const svc = newService();
    const scenario = completingScenario("with-strict-def", [
      {
        id: "boot-warning",
        type: "ocpp_sent",
        action: "BootNotification",
        severity: "warning",
      },
    ]);
    scenario.strictCompatibility = true;
    const id = svc.loadScenario(1, scenario);
    // Run without explicit options -- should use the definition's strictCompatibility default.
    svc.runScenario(1, id);
    await new Promise((r) => setTimeout(r, 200));

    const result = svc.getScenarioRunResult(id);
    expect(result).not.toBeNull();
    expect(result!.verdict).toBe("FAIL");
    expect(result!.compatibilityVerdict).toBe("FAIL");
    expect(result!.strict).toBe(true);
  });

  it("per-run strict option overrides the scenario definition's strictCompatibility", async () => {
    const svc = newService();
    const scenario = completingScenario("override-def-strict", [
      {
        id: "boot-warning",
        type: "ocpp_sent",
        action: "BootNotification",
        severity: "warning",
      },
    ]);
    scenario.strictCompatibility = true;
    const id = svc.loadScenario(1, scenario);
    // Run with explicit strict: false, overriding the definition's strictCompatibility: true.
    svc.runScenario(1, id, { strict: false });
    await new Promise((r) => setTimeout(r, 200));

    const result = svc.getScenarioRunResult(id);
    expect(result).not.toBeNull();
    expect(result!.verdict).toBe("PASS");
    expect(result!.compatibilityVerdict).toBe("WARNING");
    expect(result!.strict).toBe(false);
  });

  it("existing tests still include the new verdict fields in the result shape", async () => {
    const svc = newService();
    const id = svc.loadScenario(1, completingScenario("include-verdicts"));
    svc.runScenario(1, id);
    await new Promise((r) => setTimeout(r, 200));

    const result = svc.getScenarioRunResult(id);
    expect(result).not.toBeNull();
    expect(result).toHaveProperty("verdict");
    expect(result).toHaveProperty("conformanceVerdict");
    expect(result).toHaveProperty("compatibilityVerdict");
    expect(result).toHaveProperty("strict");
  });
});
