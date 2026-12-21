import { describe, expect, it, vi } from "vitest";
import { handleJsonCommand } from "../jsonMode";
import { forgetStationSecrets, noteStationSecrets } from "../suite/secrets";
import type { ChargePointService } from "@ocpp-cp-simulator/client/interfaces/ChargePointService";

// #1165: `scenario_report` gains format "junit"; without it the answer is the
// report object itself, as the TCK contract has it.
const report = {
  schemaVersion: 1,
  runId: "r1",
  scenarioId: "s1",
  templateId: "cert16-tc001-cold-boot",
  cpId: "cp",
  connectorId: 1,
  ocppVersion: "OCPP-1.6J",
  durationMs: 1500,
  executionState: "completed",
  verdict: "FAIL",
  conformanceVerdict: "FAIL",
  compatibilityVerdict: "PASS",
  assertions: [
    {
      id: "a1",
      type: "ocpp_present",
      status: "failed",
      description: "d",
      detail: "no <BootNotification>",
      severity: "failure",
      frameRefs: [0],
    },
  ],
  transcript: [
    {
      seq: 0,
      ts: "t",
      direction: "send",
      kind: "call",
      uniqueId: "u",
      action: "Heartbeat",
    },
  ],
  errors: [],
};

function targetFor(r: object): {
  chargePointService: ChargePointService;
  cpId: string;
} {
  return {
    chargePointService: {
      getScenarioReport: vi.fn().mockResolvedValue(r),
    } as unknown as ChargePointService,
    cpId: "cp",
  };
}

function target(): { chargePointService: ChargePointService; cpId: string } {
  return {
    chargePointService: {
      getScenarioReport: vi.fn().mockResolvedValue(report),
    } as unknown as ChargePointService,
    cpId: "cp",
  };
}

describe("JSON-Lines scenario_report format", () => {
  it("returns the report object when no format is given", async () => {
    const result = await handleJsonCommand(target(), {
      command: "scenario_report",
      params: { connector: 1, scenarioId: "s1" },
    });
    expect(result).toBe(report);
  });

  it("renders JUnit XML for format junit", async () => {
    const xml = await handleJsonCommand(target(), {
      command: "scenario_report",
      params: { connector: 1, scenarioId: "s1", format: "junit" },
    });
    expect(typeof xml).toBe("string");
    expect(xml).toContain('<testsuite name="OCPP 1.6"');
    expect(xml).toContain('name="cert16-tc001-cold-boot"');
    expect(xml).toContain("no &lt;BootNotification&gt;");
  });

  it("rejects an unknown format", async () => {
    await expect(
      handleJsonCommand(target(), {
        command: "scenario_report",
        params: { connector: 1, scenarioId: "s1", format: "html" },
      }),
    ).rejects.toThrow(/format/);
  });

  it("labels the run with the version it really used, not OCPP 1.6", async () => {
    for (const [wire, label] of [
      ["OCPP-1.6S", "OCPP 1.6S"],
      ["OCPP-2.0.1", "OCPP 2.0.1"],
      ["OCPP-1.5", "OCPP 1.5"],
    ] as const) {
      const xml = await handleJsonCommand(
        targetFor({ ...report, ocppVersion: wire }),
        {
          command: "scenario_report",
          params: { connector: 1, scenarioId: "s1", format: "junit" },
        },
      );
      expect(xml).toContain(`<testsuite name="${label}"`);
      expect(xml).toContain(`name="ocpp-version" value="${wire}"`);
    }
  });

  it("removes the secrets of the stations this process runs", async () => {
    const owner = {};
    noteStationSecrets(owner, () => ({
      cpId: "cp",
      basicAuth: { username: "svc", password: "Station-Pw-77" },
    }));
    const xml = await handleJsonCommand(
      targetFor({
        ...report,
        assertions: [
          {
            ...report.assertions[0],
            detail: "denied Station-Pw-77 or c3ZjOlN0YXRpb24tUHctNzc",
          },
        ],
      }),
      {
        command: "scenario_report",
        params: { connector: 1, scenarioId: "s1", format: "junit" },
      },
    );
    expect(xml).toContain("denied [redacted] or [redacted]");
    expect(xml).not.toContain("Station-Pw-77");
    forgetStationSecrets(owner);
  });

  it("does not remove the secrets of another station", async () => {
    const owner = {};
    noteStationSecrets(owner, () => ({
      cpId: "another-cp",
      basicAuth: { username: "svc", password: "Other-Pw-4242" },
    }));
    const xml = await handleJsonCommand(
      targetFor({
        ...report,
        assertions: [{ ...report.assertions[0], detail: "see Other-Pw-4242" }],
      }),
      {
        command: "scenario_report",
        params: { connector: 1, scenarioId: "s1", format: "junit" },
      },
    );
    expect(xml).toContain("see Other-Pw-4242");
    forgetStationSecrets(owner);
  });
});
