import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { validateScenarioSchema } from "../scenarioSchemaValidator";

function scenario(nodes: unknown[]): Record<string, unknown> {
  return {
    id: "strict",
    name: "Strict",
    targetType: "connector",
    nodes: [
      {
        id: "start",
        type: "start",
        position: { x: 0, y: 0 },
        data: { label: "Start" },
      },
      ...nodes,
      {
        id: "end",
        type: "end",
        position: { x: 0, y: 100 },
        data: { label: "End" },
      },
    ],
    edges: [],
  };
}

const delayWithTypo = {
  id: "wait",
  type: "delay",
  position: { x: 0, y: 50 },
  data: { label: "Wait", delaySeconds: 1, timout: 5 },
};

describe("validateScenarioSchema strict option (ARCH-11)", () => {
  it("keeps the default advisory: an unknown data key is valid", () => {
    expect(validateScenarioSchema(scenario([delayWithTypo]))).toEqual({
      valid: true,
      errors: [],
    });
  });

  it("reports an unknown data key with its path and node type", () => {
    expect(
      validateScenarioSchema(scenario([delayWithTypo]), { strict: true }),
    ).toEqual({
      valid: false,
      errors: [
        '/nodes/1/data/timout is not a field of a "delay" node (strict)',
      ],
    });
  });

  it("accepts base fields, per-type fields, enum branches and allOf/$ref fields", () => {
    const nodes = [
      {
        id: "trigger",
        type: "remoteStartTrigger",
        position: { x: 0, y: 10 },
        data: { label: "T", description: "d", timeout: 30, hook: "h" },
      },
      {
        id: "answer",
        type: "callResponse",
        position: { x: 0, y: 20 },
        data: {
          label: "A",
          kind: "result",
          payload: { status: "Accepted" },
          skipValidation: true,
        },
      },
    ];
    expect(validateScenarioSchema(scenario(nodes), { strict: true })).toEqual({
      valid: true,
      errors: [],
    });
  });

  it("adds strict errors after the schema's own errors", () => {
    const bad = {
      ...delayWithTypo,
      data: { label: "Wait", delaySeconds: "x", timout: 5 },
    };
    const result = validateScenarioSchema(scenario([bad]), { strict: true });
    expect(result.valid).toBe(false);
    expect(result.errors.at(-1)).toBe(
      '/nodes/1/data/timout is not a field of a "delay" node (strict)',
    );
    expect(result.errors.length).toBeGreaterThan(1);
  });

  it("leaves nodes of an unknown type to the schema's type error", () => {
    const result = validateScenarioSchema(
      scenario([
        {
          id: "x",
          type: "noSuchNode",
          position: { x: 0, y: 1 },
          data: { a: 1 },
        },
      ]),
      { strict: true },
    );
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => e.includes("(strict)"))).toBe(false);
  });

  it("passes every bundled template", () => {
    const dir = fileURLToPath(
      new URL("../../utils/scenarios", import.meta.url),
    );
    const files = readdirSync(dir).filter((f) => f.endsWith(".json"));
    expect(files.length).toBeGreaterThan(50);
    const failures = files.flatMap((file) => {
      const value: unknown = JSON.parse(
        readFileSync(path.join(dir, file), "utf8"),
      );
      const { errors } = validateScenarioSchema(value, { strict: true });
      return errors.map((e) => `${file}: ${e}`);
    });
    expect(failures).toEqual([]);
  });
});
