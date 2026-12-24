import { describe, expect, it } from "vitest";

import type { DeviceModelVariableDef } from "../../../../domain/device-model/DeviceModelRegistry";
import {
  REASON,
  checkRange,
  checkVariableValue,
  parseDecimal,
  statusInfo,
} from "../variableStatusInfo";

function def(over: Partial<DeviceModelVariableDef>): DeviceModelVariableDef {
  return {
    component: "C",
    variable: "V",
    valueKey: "k",
    sharedWith16: false,
    mutability: "ReadWrite",
    dataType: "string",
    ...over,
  } as DeviceModelVariableDef;
}

describe("statusInfo", () => {
  it("leaves additionalInfo out when there is none", () => {
    expect(statusInfo("ReadOnly")).toEqual({ reasonCode: "ReadOnly" });
    expect("additionalInfo" in statusInfo("ReadOnly")).toBe(false);
    expect(statusInfo("InvalidValue", "why")).toEqual({
      reasonCode: "InvalidValue",
      additionalInfo: "why",
    });
  });
});

describe("parseDecimal", () => {
  it("takes plain decimal numbers", () => {
    expect(parseDecimal("12")).toBe(12);
    expect(parseDecimal("-0.5")).toBe(-0.5);
    expect(parseDecimal("3.14")).toBe(3.14);
  });

  it("refuses hex, exponents, padding, separators and text", () => {
    for (const raw of [
      "0x10",
      "1e3",
      " 1",
      "1 ",
      "1,5",
      ".5",
      "5.",
      "",
      "abc",
      "+1",
    ]) {
      expect(parseDecimal(raw)).toBeUndefined();
    }
  });
});

// 2.0.1 B05.FR.07: a value incorrectly formatted for the variable is
// InvalidValue; B05.FR.08: a value outside the variable's range is
// ValueOutOfRange.
describe("checkVariableValue", () => {
  it("checks an integer for format first, then range", () => {
    const d = def({ dataType: "integer", min: 1, max: 10 });
    expect(checkVariableValue(d, "5")).toBeUndefined();
    expect(checkVariableValue(d, "5.5")?.reasonCode).toBe(REASON.invalidValue);
    expect(checkVariableValue(d, "x")?.reasonCode).toBe(REASON.invalidValue);
    expect(checkVariableValue(d, "0")?.reasonCode).toBe(REASON.valueOutOfRange);
    expect(checkVariableValue(d, "11")?.reasonCode).toBe(
      REASON.valueOutOfRange,
    );
    expect(checkVariableValue(d, "1")).toBeUndefined();
    expect(checkVariableValue(d, "10")).toBeUndefined();
  });

  it("accepts a decimal with a fraction and bounds it the same way", () => {
    const d = def({ dataType: "decimal", min: 0.5, max: 1.5 });
    expect(checkVariableValue(d, "1.25")).toBeUndefined();
    expect(checkVariableValue(d, "1")).toBeUndefined();
    expect(checkVariableValue(d, "0.4")?.reasonCode).toBe(
      REASON.valueOutOfRange,
    );
    expect(checkVariableValue(d, "1e0")?.reasonCode).toBe(REASON.invalidValue);
  });

  it("accepts true and false for a boolean, any case, and nothing else", () => {
    const d = def({ dataType: "boolean" });
    expect(checkVariableValue(d, "true")).toBeUndefined();
    expect(checkVariableValue(d, " False ")).toBeUndefined();
    expect(checkVariableValue(d, "1")?.reasonCode).toBe(REASON.invalidValue);
    expect(checkVariableValue(d, "")?.reasonCode).toBe(REASON.invalidValue);
  });

  it("holds an OptionList to its list, and any value when it lists none", () => {
    const d = def({ dataType: "OptionList", valuesList: ["A", "B"] });
    expect(checkVariableValue(d, "A")).toBeUndefined();
    expect(checkVariableValue(d, "a")?.reasonCode).toBe(REASON.invalidValue);
    expect(checkVariableValue(d, "C")?.additionalInfo).toContain("A, B");
    expect(
      checkVariableValue(def({ dataType: "OptionList" }), "anything"),
    ).toBeUndefined();
  });

  it("checks every member of a MemberList, naming the first bad one", () => {
    const d = def({ dataType: "MemberList", valuesList: ["X", "Y", "Z"] });
    expect(checkVariableValue(d, "X,Z")).toBeUndefined();
    expect(checkVariableValue(d, "X, Y")).toBeUndefined();
    expect(checkVariableValue(d, "")).toBeUndefined();
    const bad = checkVariableValue(d, "X,Q,R");
    expect(bad?.reasonCode).toBe(REASON.invalidValue);
    expect(bad?.additionalInfo).toContain("Q");
    expect(
      checkVariableValue(def({ dataType: "MemberList" }), "whatever"),
    ).toBeUndefined();
  });

  it("takes any string or dateTime", () => {
    expect(
      checkVariableValue(def({ dataType: "string" }), "free text"),
    ).toBeUndefined();
    expect(
      checkVariableValue(def({ dataType: "dateTime" }), "not a date"),
    ).toBeUndefined();
  });
});

describe("checkRange", () => {
  it("is open on a missing bound and inclusive on a present one", () => {
    expect(checkRange({}, 1e9)).toBeUndefined();
    expect(checkRange({ min: 0 }, 0)).toBeUndefined();
    expect(checkRange({ min: 0 }, -1)?.additionalInfo).toContain("minimum 0");
    expect(checkRange({ max: 5 }, 5)).toBeUndefined();
    expect(checkRange({ max: 5 }, 6)?.additionalInfo).toContain("maximum 5");
  });
});
