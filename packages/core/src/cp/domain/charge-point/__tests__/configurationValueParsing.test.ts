import { describe, expect, it } from "vitest";

import type { ConfigurationKey } from "../Configuration";
import {
  PARSE_FAILED,
  isConfigurationValueValid,
  isValueAssignable,
  parseValue,
} from "../configurationValueParsing";

const key = (over: Partial<ConfigurationKey> & { type: string }) =>
  ({
    name: "K",
    required: false,
    readonly: false,
    ...over,
  }) as unknown as ConfigurationKey;

// OCPP 1.6 §5.3 (ChangeConfiguration): a value the station cannot take is
// answered `Rejected`; parseValue's PARSE_FAILED is what maps to that.
describe("parseValue", () => {
  it("parses integers and refuses anything that is not a whole number", () => {
    const k = key({ type: "integer" });
    expect(parseValue(k, "42")).toBe(42);
    expect(parseValue(k, "-7")).toBe(-7);
    expect(parseValue(k, "1.5")).toBe(PARSE_FAILED);
    expect(parseValue(k, "abc")).toBe(PARSE_FAILED);
    expect(parseValue(k, "Infinity")).toBe(PARSE_FAILED);
    expect(parseValue(k, "NaN")).toBe(PARSE_FAILED);
  });

  it("accepts the boolean spellings true/false, any case, trimmed", () => {
    const k = key({ type: "boolean" });
    expect(parseValue(k, "true")).toBe(true);
    expect(parseValue(k, " FALSE ")).toBe(false);
    expect(parseValue(k, "1")).toBe(PARSE_FAILED);
    expect(parseValue(k, "yes")).toBe(PARSE_FAILED);
    expect(parseValue(k, "")).toBe(PARSE_FAILED);
  });

  it("reads an array-typed key as a comma-separated list (§5.3 CSL); empty is an empty list", () => {
    const k = key({ type: "array" });
    expect(
      parseValue(k, "Energy.Active.Import.Register, Power.Active.Import"),
    ).toEqual(["Energy.Active.Import.Register", "Power.Active.Import"]);
    expect(parseValue(k, "")).toEqual([]);
    expect(parseValue(k, "   ")).toEqual([]);
  });

  it("passes a string through untouched", () => {
    expect(parseValue(key({ type: "string" }), " a b ")).toBe(" a b ");
  });

  it("fails on a key type it does not know", () => {
    expect(parseValue(key({ type: "float" as never }), "1")).toBe(PARSE_FAILED);
  });
});

describe("isValueAssignable", () => {
  it("matches the runtime type to the declared key type", () => {
    expect(isValueAssignable(key({ type: "integer" }), 3)).toBe(true);
    expect(isValueAssignable(key({ type: "integer" }), 3.5)).toBe(false);
    expect(isValueAssignable(key({ type: "integer" }), "3")).toBe(false);
    expect(isValueAssignable(key({ type: "boolean" }), false)).toBe(true);
    expect(isValueAssignable(key({ type: "boolean" }), "false")).toBe(false);
    expect(isValueAssignable(key({ type: "string" }), "x")).toBe(true);
    expect(isValueAssignable(key({ type: "string" }), 1)).toBe(false);
  });

  it("accepts an array only when every element is a string", () => {
    const k = key({ type: "array" });
    expect(isValueAssignable(k, ["a", "b"])).toBe(true);
    expect(isValueAssignable(k, [])).toBe(true);
    expect(isValueAssignable(k, ["a", 1])).toBe(false);
    expect(isValueAssignable(k, "a,b")).toBe(false);
  });

  it("assigns nothing to an unknown key type", () => {
    expect(isValueAssignable(key({ type: "float" as never }), 1)).toBe(false);
  });
});

describe("isConfigurationValueValid", () => {
  it("enforces an allowed-values list on strings", () => {
    const k = key({ type: "string", allowed: ["Hard", "Soft"] });
    expect(isConfigurationValueValid(k, "Hard")).toBe(true);
    expect(isConfigurationValueValid(k, "hard")).toBe(false);
    expect(isConfigurationValueValid(k, "Other")).toBe(false);
  });

  it("enforces inclusive min and max on numbers", () => {
    const k = key({ type: "integer", min: 1, max: 10 });
    expect(isConfigurationValueValid(k, 1)).toBe(true);
    expect(isConfigurationValueValid(k, 10)).toBe(true);
    expect(isConfigurationValueValid(k, 0)).toBe(false);
    expect(isConfigurationValueValid(k, 11)).toBe(false);
  });

  it("treats a missing bound as open", () => {
    expect(
      isConfigurationValueValid(key({ type: "integer", min: 5 }), 1e9),
    ).toBe(true);
    expect(
      isConfigurationValueValid(key({ type: "integer", max: 5 }), -1e9),
    ).toBe(true);
    expect(isConfigurationValueValid(key({ type: "integer" }), 123)).toBe(true);
  });

  it("does not range-check booleans, arrays or strings without a list", () => {
    expect(
      isConfigurationValueValid(key({ type: "boolean", min: 5 }), true),
    ).toBe(true);
    expect(
      isConfigurationValueValid(key({ type: "array", max: 1 }), ["a", "b"]),
    ).toBe(true);
    expect(isConfigurationValueValid(key({ type: "string" }), "anything")).toBe(
      true,
    );
  });
});
