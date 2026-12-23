import { describe, expect, it } from "bun:test";
import {
  optionalBoolean,
  optionalEnum,
  optionalNonNegativeNumber,
  optionalString,
  requireBoolean,
  requireEnum,
  requireNonNegativeInt,
  requireNumber,
  requireObject,
  requirePositiveInt,
  requireString,
} from "../jsonModeParams";

const p = (v: unknown): Record<string, unknown> => ({ k: v });

describe("requirePositiveInt", () => {
  it("accepts integers from 1", () => {
    expect(requirePositiveInt(p(1), "k")).toBe(1);
    expect(requirePositiveInt(p(99), "k")).toBe(99);
  });
  it.each([0, -1, 1.5, "1", null, undefined, NaN, Infinity, true])(
    "refuses %p, naming the key",
    (v) => {
      expect(() => requirePositiveInt(p(v), "k")).toThrow(
        "Missing or invalid parameter: k (expected positive integer)",
      );
    },
  );
  it("a missing key is refused", () => {
    expect(() => requirePositiveInt({}, "connector")).toThrow("connector");
  });
});

describe("requireNonNegativeInt", () => {
  it("accepts 0", () => {
    expect(requireNonNegativeInt(p(0), "k")).toBe(0);
  });
  it.each([-1, 0.1, "0", null])("refuses %p", (v) => {
    expect(() => requireNonNegativeInt(p(v), "k")).toThrow(
      "expected non-negative integer",
    );
  });
});

describe("optionalNonNegativeNumber", () => {
  it("is undefined when absent or null", () => {
    expect(optionalNonNegativeNumber({}, "k")).toBeUndefined();
    expect(optionalNonNegativeNumber(p(null), "k")).toBeUndefined();
  });
  it("accepts 0 and fractions", () => {
    expect(optionalNonNegativeNumber(p(0), "k")).toBe(0);
    expect(optionalNonNegativeNumber(p(2.5), "k")).toBe(2.5);
  });
  it.each([-0.1, NaN, Infinity, "3", true])("refuses %p", (v) => {
    expect(() => optionalNonNegativeNumber(p(v), "k")).toThrow(
      "Invalid parameter: k (expected a non-negative number)",
    );
  });
});

describe("requireNumber", () => {
  it("accepts negatives and fractions", () => {
    expect(requireNumber(p(-3.5), "k")).toBe(-3.5);
  });
  it.each(["1", null, undefined, NaN])("refuses %p", (v) => {
    expect(() => requireNumber(p(v), "k")).toThrow("expected number");
  });
});

describe("string readers", () => {
  it("requireString accepts non-empty text only", () => {
    expect(requireString(p("a"), "k")).toBe("a");
    for (const bad of ["", 1, null, undefined, ["a"]]) {
      expect(() => requireString(p(bad), "k")).toThrow("expected string");
    }
  });
  it("optionalString is undefined for absent or null, refuses empty and non-strings", () => {
    expect(optionalString({}, "k")).toBeUndefined();
    expect(optionalString(p(null), "k")).toBeUndefined();
    expect(optionalString(p("a"), "k")).toBe("a");
    for (const bad of ["", 1, false]) {
      expect(() => optionalString(p(bad), "k")).toThrow(
        "Invalid parameter: k (expected non-empty string)",
      );
    }
  });
});

describe("enum readers", () => {
  const allowed = ["Accepted", "Rejected"] as const;
  it("optionalEnum returns an allowed value, undefined when absent", () => {
    expect(optionalEnum(p("Accepted"), "k", allowed)).toBe("Accepted");
    expect(optionalEnum({}, "k", allowed)).toBeUndefined();
    expect(optionalEnum(p(null), "k", allowed)).toBeUndefined();
  });
  it("names the vocabulary on a misspelt value", () => {
    expect(() => optionalEnum(p("accepted"), "k", allowed)).toThrow(
      "Invalid parameter: k (expected one of Accepted, Rejected)",
    );
    expect(() => optionalEnum(p(1), "k", allowed)).toThrow("expected one of");
  });
  it("requireEnum also refuses an absent value", () => {
    expect(requireEnum(p("Rejected"), "k", allowed)).toBe("Rejected");
    expect(() => requireEnum({}, "k", allowed)).toThrow(
      "Missing or invalid parameter: k (expected one of Accepted, Rejected)",
    );
  });
});

describe("boolean and object readers", () => {
  it("optionalBoolean accepts true/false/absent and refuses 0/1/strings", () => {
    expect(optionalBoolean(p(false), "k")).toBe(false);
    expect(optionalBoolean({}, "k")).toBeUndefined();
    for (const bad of [0, 1, "true"]) {
      expect(() => optionalBoolean(p(bad), "k")).toThrow("expected boolean");
    }
  });
  it("requireBoolean refuses absent and null", () => {
    expect(requireBoolean(p(true), "k")).toBe(true);
    expect(() => requireBoolean({}, "k")).toThrow("Missing or invalid");
    expect(() => requireBoolean(p(null), "k")).toThrow("Missing or invalid");
  });
  it("requireObject refuses null, arrays and primitives", () => {
    const o = { a: 1 };
    expect(requireObject(p(o), "k")).toBe(o);
    for (const bad of [null, [], "x", 1, undefined]) {
      expect(() => requireObject(p(bad), "k")).toThrow("expected object");
    }
  });
});
