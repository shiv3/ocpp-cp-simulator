import { describe, expect, it } from "bun:test";
import type { ScenarioRunResult } from "@ocpp-cp-simulator/core/cp/application/verification/ScenarioAssertions";
import { toRunResult } from "../runResult";
import {
  jsonLinesScenarioReport,
  renderScenarioReport,
} from "../scenarioReportJunit";

const report = (extra: Partial<ScenarioRunResult> = {}): ScenarioRunResult =>
  ({
    schemaVersion: 1,
    runId: "run-7",
    scenarioId: "sc-1",
    cpId: "CP-X",
    connectorId: 1,
    simulatorVersion: "0.0.0",
    ocppVersion: "OCPP-1.6J",
    startedAt: "2026-12-24T00:00:00.000Z",
    endedAt: "2026-12-24T00:00:01.000Z",
    durationMs: 1000,
    executionState: "completed",
    verdict: "PASS",
    conformanceVerdict: "PASS",
    compatibilityVerdict: "PASS",
    strict: false,
    assertions: [
      {
        id: "a",
        type: "ocpp_present",
        status: "passed",
        description: "d",
        severity: "failure",
      },
    ],
    transcript: [],
    errors: [],
    ...extra,
  }) as ScenarioRunResult;

describe("toRunResult", () => {
  it("copies the serialisable fields and omits stopped / responseValidation when absent", () => {
    const r = toRunResult(report());
    expect(r).toMatchObject({
      runId: "run-7",
      verdict: "PASS",
      executionState: "completed",
      durationMs: 1000,
    });
    expect(r).not.toHaveProperty("stopped");
    expect(r).not.toHaveProperty("responseValidation");
  });
  it("marks a stopped run", () => {
    expect(toRunResult(report({ stopped: true })).stopped).toBe(true);
  });
  it("keeps only the portable fields of a response violation", () => {
    const r = toRunResult(
      report({
        responseValidation: {
          mode: "warning",
          checked: 2,
          unmatched: 1,
          violations: [
            {
              kind: "schema",
              action: "Heartbeat",
              uniqueId: "u",
              frameRef: 3,
              callRef: 2,
              issues: ["x"],
              excerpt: "secret-ish",
            },
          ],
        },
      }),
    );
    expect(r.responseValidation).toEqual({
      mode: "warning",
      checked: 2,
      violations: [
        {
          kind: "schema",
          action: "Heartbeat",
          uniqueId: "u",
          frameRef: 3,
          issues: ["x"],
        },
      ],
    });
  });
});

describe("renderScenarioReport", () => {
  it("returns the report object unchanged without a format or with json (TCK contract)", () => {
    const r = report();
    expect(renderScenarioReport(r, undefined)).toBe(r);
    expect(renderScenarioReport(r, "json")).toBe(r);
  });
  it("returns null for a missing report, even for junit", () => {
    expect(renderScenarioReport(null, "junit")).toBeNull();
  });
  it("renders junit as one testsuite with one testcase named after the template or scenario", () => {
    const xml = renderScenarioReport(
      report({ templateId: "cert16-x" }),
      "junit",
    ) as string;
    expect(xml.startsWith("<?xml")).toBe(true);
    expect(xml).toContain('name="cert16-x"');
    expect(xml.match(/<testcase /g)).toHaveLength(1);
    const fallback = renderScenarioReport(report(), "junit") as string;
    expect(fallback).toContain('name="sc-1"');
  });
});

describe("jsonLinesScenarioReport parameters", () => {
  const ops = (r: ScenarioRunResult | null) => ({
    getScenarioReport: async () => r,
  });
  it("requires a positive integer connector and a scenario id", async () => {
    await expect(
      jsonLinesScenarioReport(ops(null), { scenarioId: "s" }),
    ).rejects.toThrow("connector");
    await expect(
      jsonLinesScenarioReport(ops(null), { connector: 0, scenarioId: "s" }),
    ).rejects.toThrow("connector");
    await expect(
      jsonLinesScenarioReport(ops(null), { connector: 1.5, scenarioId: "s" }),
    ).rejects.toThrow("connector");
    await expect(
      jsonLinesScenarioReport(ops(null), { connector: 1 }),
    ).rejects.toThrow("scenarioId");
  });
  it("accepts only json and junit as format", async () => {
    await expect(
      jsonLinesScenarioReport(ops(null), {
        connector: 1,
        scenarioId: "s",
        format: "xml",
      }),
    ).rejects.toThrow("format must be one of: json, junit");
  });
  it("passes connector, scenario and run id to the lookup", async () => {
    const seen: unknown[][] = [];
    await jsonLinesScenarioReport(
      {
        getScenarioReport: async (...args: unknown[]) => {
          seen.push(args);
          return null;
        },
      } as never,
      { connector: 2, scenarioId: "s", runId: "r" },
    );
    expect(seen).toEqual([[2, "s", "r"]]);
  });
  it("rejects a non-string runId", async () => {
    await expect(
      jsonLinesScenarioReport(ops(null), {
        connector: 1,
        scenarioId: "s",
        runId: 5,
      }),
    ).rejects.toThrow("runId");
  });
});
