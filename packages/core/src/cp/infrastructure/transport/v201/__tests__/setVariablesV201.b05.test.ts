import type { SetVariablesRequestV201 } from "@ocpp-cp-simulator/ocpp/index";
import { describe, expect, it } from "vitest";
import {
  ConfigurationKeys,
  ConfigurationStore,
} from "../../../../domain/charge-point/ConfigurationStore";
import { handleSetVariablesV201 } from "../setVariablesV201";

// OCPP 2.0.1 Part 2 B05 (Set Variables) requirements that
// setVariablesV201.test.ts does not pin: value format (B05.FR.07), the
// attributeType of every result (B05.FR.03, B05.FR.12) and per-element
// independence (B05.FR.01).

type Data = SetVariablesRequestV201["setVariableData"][number];

function store(): ConfigurationStore {
  return new ConfigurationStore(
    [
      { key: ConfigurationKeys.Core.HeartbeatInterval, value: 300 },
      {
        key: ConfigurationKeys.LocalAuthListManagement.LocalAuthListEnabled,
        value: true,
      },
    ],
    null,
  );
}

function heartbeat(value: string, attributeType?: Data["attributeType"]): Data {
  return {
    attributeValue: value,
    component: { name: "OCPPCommCtrlr" },
    variable: { name: "HeartbeatInterval" },
    ...(attributeType ? { attributeType } : {}),
  };
}

function set(s: ConfigurationStore, ...data: Data[]) {
  return handleSetVariablesV201(
    { setVariableData: data as [Data, ...Data[]] },
    s,
  ).setVariableResult;
}

describe("SetVariables value format (B05.FR.07)", () => {
  // HeartbeatInterval is an integer (Part 2 Referenced Components and
  // Variables, OCPPCommCtrlr). docs/concepts/variable-monitoring.md: an
  // exponent, a sign or padding is not a plain number.
  it.each(["abc", "1.5", "", "1e3", " 120"])(
    "an integer variable set to %p is Rejected and keeps its value",
    (value) => {
      const s = store();
      const [result] = set(s, heartbeat(value));
      expect(result.attributeStatus).toBe("Rejected");
      expect(s.getInteger("HeartbeatInterval")).toBe(300);
    },
  );

  it("an incorrectly formatted element does not affect the others (B05.FR.01, B05.FR.10)", () => {
    const s = store();
    const results = set(s, heartbeat("abc"), {
      attributeValue: "false",
      component: { name: "LocalAuthListCtrlr" },
      variable: { name: "Enabled" },
    });
    expect(results.map((r) => r.attributeStatus)).toEqual([
      "Rejected",
      "Accepted",
    ]);
    expect(s.getBoolean("LocalAuthListEnabled")).toBe(false);
    expect(s.getInteger("HeartbeatInterval")).toBe(300);
  });
});

describe("attributeType of every SetVariableResult (B05.FR.03, B05.FR.12)", () => {
  it("an accepted element without attributeType answers Actual (B05.FR.12)", () => {
    const [result] = set(store(), heartbeat("120"));
    expect(result).toMatchObject({
      attributeStatus: "Accepted",
      attributeType: "Actual",
    });
  });

  // Product defect TT-D2 (findings/t-top20-bugs.md): only Accepted results
  // carry attributeType. B05.FR.12 has no status in its precondition.
  it.fails.each<[string, Data]>([
    [
      "UnknownComponent",
      {
        attributeValue: "1",
        component: { name: "NoSuchCtrlr" },
        variable: { name: "X" },
      },
    ],
    [
      "UnknownVariable",
      {
        attributeValue: "1",
        component: { name: "OCPPCommCtrlr" },
        variable: { name: "NoSuchVariable" },
      },
    ],
    ["Rejected (badly formatted)", heartbeat("abc")],
  ])(
    "a %s result for an element without attributeType still carries attributeType Actual (B05.FR.12)",
    (_label, data) => {
      const [result] = set(store(), data);
      expect(result.attributeType).toBe("Actual");
    },
  );

  // Product defect TT-D2: the NotSupportedAttributeType answer drops the
  // attributeType the request named.
  it.fails(
    "a NotSupportedAttributeType result repeats the requested attributeType (B05.FR.03, B05.FR.06)",
    () => {
      const [result] = set(store(), heartbeat("60", "MaxSet"));
      expect(result).toMatchObject({
        attributeStatus: "NotSupportedAttributeType",
        attributeType: "MaxSet",
      });
    },
  );
});
