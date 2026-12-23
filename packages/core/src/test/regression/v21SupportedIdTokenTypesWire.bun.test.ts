// OCPP 2.1 Part 2 §2.3.9: a 2.1 station reports the required
// AuthCtrlr.SupportedIdTokenTypes; a 2.0.1 station does not have it.
import { expect, test } from "bun:test";
import { Rig } from "../goldenWire/rig";

const request = {
  getVariableData: [
    {
      component: { name: "AuthCtrlr" },
      variable: { name: "SupportedIdTokenTypes" },
    },
  ],
};

for (const [version, expected] of [
  [
    "2.1",
    {
      attributeStatus: "Accepted",
      attributeValue:
        "Central,DirectPayment,eMAID,EVCCID,ISO14443,ISO15693,KeyCode,Local,MacAddress,NoAuthorization,VIN",
    },
  ],
  ["2.0.1", { attributeStatus: "UnknownVariable" }],
] as const) {
  test(`GetVariables AuthCtrlr.SupportedIdTokenTypes on ${version}`, async () => {
    const rig = await Rig.create({ version });
    try {
      const answer = await rig.csms.call("GetVariables", request);
      const [result] = (
        answer.payload as { getVariableResult: Record<string, unknown>[] }
      ).getVariableResult;
      expect(result).toMatchObject(expected);
    } finally {
      await rig.dispose();
    }
  });
}
