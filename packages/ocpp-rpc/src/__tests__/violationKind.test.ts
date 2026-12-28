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

describe("violationKind", () => {
  it("an empty issue list is a format violation", () => {
    expect(violationKind([])).toBe("format");
  });

  it.each([
    ["structure", "format"],
    ["occurrence", "occurrence"],
    ["type", "type"],
    ["value", "property"],
    ["limit", "format"],
    ["unknown-action", "format"],
  ] as const)("category %s is a %s violation", (category, kind) => {
    expect(violationKind([{ category }])).toBe(kind);
  });

  it("the first issue decides, as it decides the SDK's error code", () => {
    expect(
      violationKind([{ category: "value" }, { category: "structure" }]),
    ).toBe("property");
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
