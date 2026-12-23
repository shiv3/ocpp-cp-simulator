import { describe, expect, it } from "vitest";

import {
  OCPP16_RPC_DIALECT,
  OCPP21_RPC_DIALECT,
  OCPP2X_RPC_DIALECT,
  violationKind,
} from "@ocpp-cp-simulator/ocpp-rpc/index";
import {
  OCPPErrorCodeV16,
  OCPPErrorCodeV201,
} from "@ocpp-cp-simulator/ocpp/index";

const issue = (keyword: string, instancePath = "/a") => ({
  keyword,
  instancePath,
  message: keyword,
});

describe("violationKind", () => {
  it("an empty issue list is a format violation", () => {
    expect(violationKind([])).toBe("format");
  });

  it.each([
    ["required", "occurrence"],
    ["minItems", "occurrence"],
    ["maxItems", "occurrence"],
    ["type", "type"],
    ["enum", "property"],
    ["const", "property"],
    ["minimum", "property"],
    ["maximum", "property"],
    ["exclusiveMinimum", "property"],
    ["exclusiveMaximum", "property"],
    ["multipleOf", "property"],
    ["minLength", "property"],
    ["maxLength", "property"],
    ["pattern", "property"],
    ["format", "property"],
    ["additionalProperties", "format"],
    ["somethingElse", "format"],
  ])("keyword %s is a %s violation", (keyword, kind) => {
    expect(violationKind([issue(keyword)])).toBe(kind);
  });

  it("a payload that is not an object at all (type error at the root) is a format violation", () => {
    expect(violationKind([issue("type", "")])).toBe("format");
  });

  it("a type error below the root stays a type violation", () => {
    expect(violationKind([issue("type", "/a")])).toBe("type");
  });

  it("the most structural issue wins, whatever the order", () => {
    const all = [
      issue("enum"),
      issue("type"),
      issue("required"),
      issue("additionalProperties"),
    ];
    expect(violationKind(all)).toBe("format");
    expect(violationKind([...all].reverse())).toBe("format");
    expect(violationKind([issue("enum"), issue("type")])).toBe("type");
    expect(violationKind([issue("enum"), issue("required")])).toBe(
      "occurrence",
    );
  });
});

describe("dialect tables", () => {
  it("1.6 spells the codes the 1.6 way", () => {
    expect(OCPP16_RPC_DIALECT.violationCodes).toEqual({
      format: "FormationViolation",
      occurrence: "OccurenceConstraintViolation",
      type: "TypeConstraintViolation",
      property: "PropertyConstraintViolation",
    });
    expect(OCPP16_RPC_DIALECT.notImplemented).toBe(
      OCPPErrorCodeV16.NotImplemented,
    );
    expect(OCPP16_RPC_DIALECT.internalError).toBe(
      OCPPErrorCodeV16.InternalError,
    );
    expect(OCPP16_RPC_DIALECT.ocpp21MessageTypes).toBe(false);
  });

  it("2.0.1 spells them the 2.x way and has a framework error", () => {
    expect(OCPP2X_RPC_DIALECT.violationCodes).toEqual({
      format: "FormatViolation",
      occurrence: "OccurrenceConstraintViolation",
      type: "TypeConstraintViolation",
      property: "PropertyConstraintViolation",
    });
    expect(OCPP2X_RPC_DIALECT.rpcFrameworkError).toBe(
      OCPPErrorCodeV201.RpcFrameworkError,
    );
    expect(OCPP2X_RPC_DIALECT.ocpp21MessageTypes).toBe(false);
  });

  it("2.1 is 2.0.1 plus the CALLRESULTERROR and SEND message types", () => {
    expect({ ...OCPP21_RPC_DIALECT, ocpp21MessageTypes: false }).toEqual(
      OCPP2X_RPC_DIALECT,
    );
    expect(OCPP21_RPC_DIALECT.ocpp21MessageTypes).toBe(true);
  });

  it("every dialect has a code for each of the four violation kinds", () => {
    for (const dialect of [OCPP16_RPC_DIALECT, OCPP2X_RPC_DIALECT]) {
      expect(Object.keys(dialect.violationCodes).sort()).toEqual([
        "format",
        "occurrence",
        "property",
        "type",
      ]);
    }
  });
});
