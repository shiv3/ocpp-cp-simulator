import { describe, expect, it } from "vitest";
import { validateScenarioSchema } from "../scenarioSchemaValidator";

// Schema 1.14: the response_time assertion (maxMs, occurrence "all") and
// withinMs on an ocppCall node validate; files written before 1.14 still do.

const scenario = (extra: Record<string, unknown> = {}, callData = {}) => ({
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
      id: "call",
      type: "ocppCall",
      position: { x: 0, y: 0 },
      data: {
        label: "Heartbeat",
        action: "Heartbeat",
        payload: {},
        ...callData,
      },
    },
  ],
  edges: [{ id: "e", source: "start", target: "call" }],
  ...extra,
});

const assertion = (extra: Record<string, unknown>) => ({
  assertions: [
    { id: "a", type: "response_time", action: "Heartbeat", ...extra },
  ],
});

describe("schema 1.14 tags", () => {
  it("accepts a string array and flags anything else", () => {
    expect(
      validateScenarioSchema(scenario({ tags: ["core", "smoke"] })).errors,
    ).toEqual([]);
    expect(validateScenarioSchema(scenario({ tags: "core" })).valid).toBe(
      false,
    );
    expect(validateScenarioSchema(scenario({ tags: [1] })).valid).toBe(false);
  });
});

describe("schema 1.14 response_time", () => {
  it.each([
    { maxMs: 250 },
    { maxMs: 0 },
    { maxMs: 250, occurrence: 2 },
    { maxMs: 250, occurrence: "any" },
    { maxMs: 250, occurrence: "all", severity: "warning" },
  ])("accepts the assertion %j", (extra) => {
    expect(validateScenarioSchema(scenario(assertion(extra))).errors).toEqual(
      [],
    );
  });

  it.each([
    { maxMs: -1 },
    { maxMs: "250" },
    { maxMs: 250, occurrence: "some" },
  ])("flags the assertion %j", (extra) => {
    expect(validateScenarioSchema(scenario(assertion(extra))).valid).toBe(
      false,
    );
  });

  it("accepts withinMs on an ocppCall and flags a bad one", () => {
    expect(
      validateScenarioSchema(scenario({}, { withinMs: 100 })).errors,
    ).toEqual([]);
    expect(validateScenarioSchema(scenario({}, { withinMs: -5 })).valid).toBe(
      false,
    );
    expect(
      validateScenarioSchema(scenario({}, { withinMs: "100" })).valid,
    ).toBe(false);
  });

  it("still accepts a scenario stamped with an older version and no new field", () => {
    for (const schemaVersion of ["1.0", "1.12", "1.13"]) {
      expect(
        validateScenarioSchema(
          scenario({
            schemaVersion,
            assertions: [{ id: "a", type: "ocpp_sent", action: "Heartbeat" }],
          }),
        ).errors,
      ).toEqual([]);
    }
  });
});

describe('occurrence "all" is limited to response_time', () => {
  it("flags it on another assertion type", () => {
    const result = validateScenarioSchema(
      scenario({
        assertions: [
          {
            id: "a",
            type: "ocpp_sent",
            action: "Heartbeat",
            occurrence: "all",
          },
        ],
      }),
    );
    expect(result.valid).toBe(false);
  });

  it('accepts "all" on callresult_received (every CALL answered with a CALLRESULT)', () => {
    expect(
      validateScenarioSchema(
        scenario({
          assertions: [
            {
              id: "a",
              type: "callresult_received",
              action: "TransactionEvent",
              occurrence: "all",
            },
          ],
        }),
      ).errors,
    ).toEqual([]);
  });

  it('still accepts "any" on payload_match', () => {
    expect(
      validateScenarioSchema(
        scenario({
          assertions: [
            {
              id: "a",
              type: "payload_match",
              action: "Heartbeat",
              payload: {},
              occurrence: "any",
            },
          ],
        }),
      ).errors,
    ).toEqual([]);
  });
});

describe("schema 1.14 statuses of response_status", () => {
  const withStatuses = (extra: Record<string, unknown>) => ({
    assertions: [
      { id: "a", type: "response_status", action: "DataTransfer", ...extra },
    ],
  });
  it("accepts a list of statuses", () => {
    expect(
      validateScenarioSchema(
        scenario(withStatuses({ statuses: ["Accepted", "UnknownVendorId"] })),
      ).errors,
    ).toEqual([]);
  });
  it("flags an empty list, a non-string, the list with status, and another type", () => {
    for (const extra of [
      { statuses: [] },
      { statuses: [1] },
      { statuses: ["Accepted"], status: "Accepted" },
    ]) {
      expect(validateScenarioSchema(scenario(withStatuses(extra))).valid).toBe(
        false,
      );
    }
    expect(
      validateScenarioSchema(
        scenario({
          assertions: [
            {
              id: "a",
              type: "ocpp_received",
              action: "Reset",
              statuses: ["Accepted"],
            },
          ],
        }),
      ).valid,
    ).toBe(false);
  });
  it("idtag_info_status takes the list too, and not with status", () => {
    const idTag = (extra: Record<string, unknown>) =>
      scenario({
        assertions: [
          { id: "a", type: "idtag_info_status", action: "Authorize", ...extra },
        ],
      });
    expect(
      validateScenarioSchema(idTag({ statuses: ["Invalid", "Unknown"] }))
        .errors,
    ).toEqual([]);
    expect(
      validateScenarioSchema(
        idTag({ statuses: ["Invalid"], status: "Invalid" }),
      ).valid,
    ).toBe(false);
  });
});

describe("schema 1.14 of on payload_match", () => {
  const withOf = (extra: Record<string, unknown>) => ({
    assertions: [
      {
        id: "a",
        type: "payload_match",
        action: "Heartbeat",
        payload: { currentTime: "2026-12-24T00:00:00Z" },
        ...extra,
      },
    ],
  });
  it("accepts of call and of response", () => {
    for (const side of ["call", "response"]) {
      expect(
        validateScenarioSchema(scenario(withOf({ of: side }))).errors,
      ).toEqual([]);
    }
  });
  it("flags another value and of on another type", () => {
    expect(
      validateScenarioSchema(scenario(withOf({ of: "answer" }))).valid,
    ).toBe(false);
    expect(
      validateScenarioSchema(
        scenario({
          assertions: [
            {
              id: "a",
              type: "response_status",
              action: "Heartbeat",
              status: "Accepted",
              of: "response",
            },
          ],
        }),
      ).valid,
    ).toBe(false);
  });
});

describe("schema 1.14 bounds in payload_match", () => {
  const pm = (extra: Record<string, unknown>) => ({
    assertions: [
      { id: "a", type: "payload_match", action: "GetVariables", ...extra },
    ],
  });
  it("accepts occurrence all and a matcher with maxItems in the payload", () => {
    expect(
      validateScenarioSchema(
        scenario(
          pm({
            direction: "received",
            occurrence: "all",
            payload: { getVariableData: { $match: { maxItems: 4 } } },
          }),
        ),
      ).errors,
    ).toEqual([]);
  });
  it("accepts minItems and maxItems in a switch case and flags a negative bound", () => {
    const withCase = (c: unknown) => ({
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
          id: "sw",
          type: "switch",
          position: { x: 0, y: 0 },
          data: { label: "Switch", value: [1], cases: [c] },
        },
      ],
      edges: [{ id: "e", source: "start", target: "sw" }],
    });
    expect(
      validateScenarioSchema(withCase({ $match: { minItems: 1, maxItems: 4 } }))
        .errors,
    ).toEqual([]);
    expect(
      validateScenarioSchema(withCase({ $match: { maxItems: -1 } })).valid,
    ).toBe(false);
  });
});
