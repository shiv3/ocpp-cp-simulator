import { describe, expect, it } from "vitest";
import { validateScenarioSchema } from "../scenarioSchemaValidator";

// Schema 1.14 (#1167): `validateCsmsResponses: false` opts a scenario out of
// the check of the CSMS's CALLRESULT / CALLERROR frames.

const scenario = (extra: Record<string, unknown> = {}) => ({
  schemaVersion: "1.14",
  id: "s",
  name: "s",
  targetType: "connector",
  targetId: 1,
  nodes: [
    {
      id: "start",
      type: "start",
      position: { x: 0, y: 0 },
      data: { label: "Start" },
    },
  ],
  edges: [],
  ...extra,
});

describe("schema 1.14 validateCsmsResponses", () => {
  it("accepts a boolean, or no field at all", () => {
    expect(validateScenarioSchema(scenario()).errors).toEqual([]);
    expect(
      validateScenarioSchema(scenario({ validateCsmsResponses: false })).errors,
    ).toEqual([]);
    expect(
      validateScenarioSchema(scenario({ validateCsmsResponses: true })).errors,
    ).toEqual([]);
  });

  it("flags anything else", () => {
    expect(
      validateScenarioSchema(scenario({ validateCsmsResponses: "no" })).valid,
    ).toBe(false);
  });
});
