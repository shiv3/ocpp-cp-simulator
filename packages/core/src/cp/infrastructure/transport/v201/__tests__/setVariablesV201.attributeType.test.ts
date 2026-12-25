import { describe, expect, it } from "vitest";
import type { SetVariablesRequestV201 } from "@ocpp-cp-simulator/ocpp/index";
import { handleSetVariablesV201 } from "../setVariablesV201";
import {
  ConfigurationKeys,
  ConfigurationStore,
} from "../../../../domain/charge-point/ConfigurationStore";

// OCPP 2.0.1 Part 2 B05.FR.03 (a requested attributeType is repeated) and
// B05.FR.12 (none requested: the result says Actual). Neither depends on the
// result's status.

function store(): ConfigurationStore {
  return new ConfigurationStore(
    [{ key: ConfigurationKeys.Core.HeartbeatInterval, value: 300 }],
    null,
  );
}

type Result = ReturnType<
  typeof handleSetVariablesV201
>["setVariableResult"][number];

function setOne(
  data: SetVariablesRequestV201["setVariableData"][number],
): Result {
  return handleSetVariablesV201({ setVariableData: [data] }, store())
    .setVariableResult[0];
}

describe("SetVariables results carry the attributeType (B05.FR.03, B05.FR.12)", () => {
  it.each([
    ["UnknownComponent", { name: "NoSuchCtrlr" }, { name: "X" }, "1"],
    ["UnknownVariable", { name: "OCPPCommCtrlr" }, { name: "Nope" }, "1"],
    [
      "Rejected",
      { name: "OCPPCommCtrlr" },
      { name: "HeartbeatInterval" },
      "not-a-number",
    ],
  ])(
    "a %s result without a requested attributeType says Actual",
    (status, component, variable, attributeValue) => {
      const result = setOne({ component, variable, attributeValue });
      expect(result.attributeStatus).toBe(status);
      expect(result.attributeType).toBe("Actual");
    },
  );

  it("a NotSupportedAttributeType result repeats the requested attributeType", () => {
    const result = setOne({
      component: { name: "OCPPCommCtrlr" },
      variable: { name: "HeartbeatInterval" },
      attributeType: "MaxSet",
      attributeValue: "1",
    });
    expect(result.attributeStatus).toBe("NotSupportedAttributeType");
    expect(result.attributeType).toBe("MaxSet");
  });
});
