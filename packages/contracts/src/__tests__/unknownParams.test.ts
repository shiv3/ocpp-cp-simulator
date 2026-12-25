import { describe, expect, it } from "vitest";
import { z } from "zod";
import { METHODS } from "../methods";
import {
  describeUnknownParams,
  strictParams,
  unknownParamKeys,
} from "../unknownParams";

// SPEC-09: a key the method's schema does not declare is refused, not dropped.
describe("unknownParamKeys", () => {
  it("names a top-level key the schema does not declare", () => {
    expect(
      unknownParamKeys(METHODS.start_transaction.params, {
        connector: 1,
        tagid: "T",
      }),
    ).toEqual(["tagid"]);
  });

  it("names a nested key with its path", () => {
    const schema = z.object({
      a: z.object({ b: z.number() }).optional(),
      list: z.array(z.object({ c: z.string() })),
    });
    expect(
      unknownParamKeys(schema, { a: { b: 1, x: 2 }, list: [{ c: "", y: 1 }] }),
    ).toEqual(["a.x", "list[0].y"]);
  });

  it("follows the union branch the value parses as", () => {
    const schema = z.union([
      z.object({ kind: z.literal("a"), a: z.number() }),
      z.object({ kind: z.literal("b"), b: z.number() }),
    ]);
    expect(unknownParamKeys(schema, { kind: "b", b: 1 })).toEqual([]);
    expect(unknownParamKeys(schema, { kind: "b", b: 1, a: 1 })).toEqual(["a"]);
  });

  it("does not look into objects that allow extra keys", () => {
    expect(
      unknownParamKeys(z.looseObject({ a: z.number() }), { a: 1, b: 2 }),
    ).toEqual([]);
    expect(
      unknownParamKeys(z.object({ a: z.record(z.string(), z.unknown()) }), {
        a: { anything: 1 },
      }),
    ).toEqual([]);
  });

  it("accepts every method's empty params", () => {
    for (const [method, def] of Object.entries(METHODS)) {
      expect([method, unknownParamKeys(def.params, {})]).toEqual([method, []]);
    }
  });
});

describe("strictParams", () => {
  it("refuses, naming every unknown key", () => {
    expect(
      strictParams(METHODS.start_transaction.params, {
        connector: 1,
        tagid: "T",
        bogus: 1,
      }).refusal,
    ).toBe('unknown params "tagid", "bogus"');
  });

  it('keeps the old behaviour for "$lenient": true and takes the flag off', () => {
    const result = strictParams(METHODS.start_transaction.params, {
      connector: 1,
      tagid: "T",
      $lenient: true,
    });
    expect(result).toEqual({
      params: { connector: 1, tagid: "T" },
      refusal: undefined,
    });
  });

  it("points a cpId inside params at the envelope", () => {
    expect(describeUnknownParams(["cpId"])).toBe(
      'unknown param "cpId": cpId belongs beside "method", not inside "params"',
    );
  });
});
