import { describe, expect, it } from "vitest";
import { scenarioNeeds } from "../scenarioNeeds";

describe("scenarioNeeds (#1166)", () => {
  it("lists the hooks and profile keys of nested and referenced values", () => {
    const needs = scenarioNeeds({
      nodes: [
        { type: "start", data: {} },
        {
          type: "csmsCallTrigger",
          data: { action: "Reset", hook: "reset_soft" },
        },
        // The same hook twice is one need; an empty name is none.
        {
          type: "csmsCallTrigger",
          data: { action: "Reset", hook: "reset_soft" },
        },
        { type: "csmsCallTrigger", data: { action: "Reset", hook: "" } },
        // `hook` on another node type is not a hook.
        { type: "delay", data: { hook: "not_a_hook" } },
        {
          type: "ocppCall",
          data: {
            action: "Authorize",
            payload: {
              idTag: { $from: "profile.id_tokens.valid" },
              nested: [{ deep: { $from: "profile.connector_id" } }],
              fromCall: { $from: "call.payload.x" },
            },
          },
        },
        {
          type: "switch",
          data: {
            value: { $from: "profile.id_tokens.invalid" },
            cases: [{ $match: { equals: 1 } }],
          },
        },
      ],
      edges: [
        {
          id: "loop",
          kind: "loop",
          loop: { until: { value: { $from: "profile.retries" }, cases: [] } },
        },
      ],
    });
    expect(needs).toEqual({
      hooks: ["reset_soft"],
      profileKeys: [
        "connector_id",
        "id_tokens.invalid",
        "id_tokens.valid",
        "retries",
      ],
    });
  });

  it("needs nothing from a scenario without hooks or profile references", () => {
    expect(
      scenarioNeeds({
        nodes: [{ type: "csmsCallTrigger", data: { action: "Reset" } }],
        edges: [],
      }),
    ).toEqual({ hooks: [], profileKeys: [] });
  });

  it("does not take an object with other keys beside $from for a reference", () => {
    expect(
      scenarioNeeds({
        nodes: [{ type: "x", data: { v: { $from: "profile.a", other: 1 } } }],
      }).profileKeys,
    ).toEqual([]);
  });
});
