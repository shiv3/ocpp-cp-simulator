import { describe, expect, it } from "vitest";
import {
  NORMALIZE_DEPTH_LIMIT,
  encodeCall,
  encodeCallError,
  encodeCallResult,
  encodeExpertCallError,
  isVersionErrorCode,
  withoutUndefinedMembers,
} from "../ocppWire";

/**
 * The adapter between the station and the SDK codec (open-ocpp-stack/ocpp-ts#34):
 * docs/analyses/ocpp-protocol-stack.md#the-sdk-codec. Review of #1745: what it
 * changes in a frame before the SDK sees it, on purpose, and what it leaves
 * for the SDK to refuse.
 */

const V16 = "OCPP-1.6J";
const V201 = "OCPP-2.0.1";

describe("withoutUndefinedMembers", () => {
  it("drops undefined object members, as JSON.stringify did", () => {
    const payload = {
      a: 1,
      b: undefined,
      c: { d: undefined, e: [{ f: undefined }] },
    };
    expect(withoutUndefinedMembers(payload)).toEqual({ a: 1, c: { e: [{}] } });
    expect(JSON.stringify(withoutUndefinedMembers(payload))).toBe(
      JSON.stringify(payload),
    );
    expect(payload.c).toHaveProperty("d");
  });

  it("returns a payload without undefined as it is", () => {
    const payload = { a: [1, { b: "x" }] };
    expect(withoutUndefinedMembers(payload)).toBe(payload);
  });

  it("keeps undefined array elements and holes for the SDK to refuse", () => {
    const elements = [1, undefined];
    // eslint-disable-next-line no-sparse-arrays
    const holes = [1, , 2];
    expect(withoutUndefinedMembers({ elements }).elements).toBe(elements);
    expect(withoutUndefinedMembers({ holes }).holes).toBe(holes);
    for (const list of [elements, holes]) {
      const encoded = encodeCall(V16, "m1", "DataTransfer", { list });
      expect(encoded).toMatchObject({ ok: false, reason: "invalid-payload" });
    }
  });

  it("does not walk a Date or a class instance, which the SDK refuses", () => {
    class Box {
      readonly x: undefined = undefined;
    }
    for (const value of [new Date(0), new Box()]) {
      expect(withoutUndefinedMembers({ value }).value).toBe(value);
      expect(encodeCall(V16, "m1", "DataTransfer", { value })).toMatchObject({
        ok: false,
        reason: "invalid-payload",
      });
    }
  });

  it("leaves a toJSON member for the SDK to refuse", () => {
    const value = { toJSON: () => "x", y: undefined };
    expect(withoutUndefinedMembers({ value }).value).toEqual({
      toJSON: value.toJSON,
    });
    expect(encodeCall(V16, "m1", "DataTransfer", { value })).toMatchObject({
      ok: false,
      reason: "invalid-payload",
    });
  });

  it("returns a cycle as it is, and the SDK refuses it", () => {
    const cycle: Record<string, unknown> = { a: undefined };
    cycle.self = cycle;
    expect(() => withoutUndefinedMembers(cycle)).not.toThrow();
    expect(encodeCall(V16, "m1", "DataTransfer", cycle)).toMatchObject({
      ok: false,
      reason: "invalid-payload",
    });
  });

  it("stops at the first cycle, even one that many branches share", () => {
    const leaf: Record<string, unknown> = { a: undefined };
    leaf.self = leaf;
    let shared: Record<string, unknown> = leaf;
    for (let i = 0; i < 40; i++) shared = { left: shared, right: shared };
    const started = performance.now();
    expect(withoutUndefinedMembers(shared)).toBe(shared);
    expect(encodeCall(V16, "m1", "DataTransfer", shared)).toMatchObject({
      ok: false,
      reason: "invalid-payload",
    });
    expect(performance.now() - started).toBeLessThan(1_000);
  });

  it("never throws on a deep payload: past its limit the SDK decides", () => {
    let deep: Record<string, unknown> = { leaf: true };
    for (let i = 0; i < 100_000; i++) deep = { next: deep };
    expect(() => withoutUndefinedMembers(deep)).not.toThrow();
    expect(() => encodeCall(V16, "m1", "DataTransfer", deep)).not.toThrow();

    let shallow: Record<string, unknown> = { leaf: undefined };
    for (let i = 0; i < NORMALIZE_DEPTH_LIMIT - 2; i++)
      shallow = { next: shallow };
    expect(encodeCall(V16, "m1", "DataTransfer", shallow).ok).toBe(true);
  });
});

describe("encodeCall and encodeCallResult", () => {
  it("refuse a payload that is not an object or null", () => {
    for (const payload of [[], "x", 1]) {
      expect(encodeCall(V16, "m1", "Heartbeat", payload)).toMatchObject({
        ok: false,
        reason: "invalid-payload",
      });
      expect(encodeCallResult(V16, "m1", payload)).toMatchObject({
        ok: false,
        reason: "invalid-payload",
      });
    }
  });

  it("write the bytes JSON.stringify wrote", () => {
    const payload = { status: "Accepted", info: undefined };
    expect(encodeCallResult(V201, "m1", payload)).toEqual({
      ok: true,
      raw: JSON.stringify([3, "m1", payload]),
    });
  });
});

describe("the nominal and the expert CALLERROR", () => {
  it("encodes a code of the version's table", () => {
    expect(encodeCallError(V16, "m1", "FormationViolation", "bad")).toEqual({
      ok: true,
      raw: '[4,"m1","FormationViolation","bad",{}]',
    });
  });

  it("refuses a code the version does not define, a misspelling included", () => {
    expect(encodeCallError(V16, "m1", "FormatViolation", "bad")).toMatchObject({
      ok: false,
      reason: "unknown-error-code",
    });
    expect(
      encodeCallError(V201, "m1", "OccurenceConstraintViolation", "bad"),
    ).toMatchObject({ ok: false, reason: "unknown-error-code" });
    expect(isVersionErrorCode(V16, "FormatViolation")).toBe(false);
    expect(isVersionErrorCode(V201, "FormatViolation")).toBe(true);
  });

  it("writes an expert CALLERROR as given, with any code", () => {
    expect(
      encodeExpertCallError("m1", "FormatViolation", "bad", { a: 1 }),
    ).toBe('[4,"m1","FormatViolation","bad",{"a":1}]');
  });
});
