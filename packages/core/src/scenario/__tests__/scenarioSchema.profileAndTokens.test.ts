import { describe, expect, it } from "vitest";
import { validateScenarioSchema } from "../scenarioSchemaValidator";

// The `profile` $from root (resolveFrom.ts) and csmsExpectations.tokens
// (types/assertions.ts) are documented in scenario-format.md; the schema
// has to accept and type them.

const scenario = (extra: Record<string, unknown>, requestId: unknown = 1) => ({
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
    {
      id: "n",
      type: "notify",
      position: { x: 0, y: 0 },
      data: {
        label: "notify",
        kind: "logStatus",
        status: "Uploading",
        requestId,
      },
    },
  ],
  edges: [],
  ...extra,
});

describe("scenario schema: profile root and csmsExpectations.tokens", () => {
  it("accepts a $from on the profile root", () => {
    expect(
      validateScenarioSchema(scenario({}, { $from: "profile.request_id" }))
        .errors,
    ).toEqual([]);
  });

  it("still refuses an unknown root", () => {
    expect(
      validateScenarioSchema(scenario({}, { $from: "profiles.x" })).valid,
    ).toBe(false);
  });

  it("accepts csmsExpectations.tokens as an object of strings", () => {
    expect(
      validateScenarioSchema(
        scenario({
          csmsExpectations: { tokens: { "CERT023-INV": "invalid" } },
        }),
      ).errors,
    ).toEqual([]);
  });

  it.each([[["invalid"]], [{ TAG: 1 }], ["invalid"]])(
    "refuses csmsExpectations.tokens %j",
    (tokens) => {
      expect(
        validateScenarioSchema(scenario({ csmsExpectations: { tokens } }))
          .valid,
      ).toBe(false);
    },
  );
});
