// OCPP 2.1 R04 and Q08.FR.11 through the wire: a station without DER control
// or aFRR answers with the status the specification gives for that case.
import { expect, test } from "bun:test";
import { Rig } from "../goldenWire/rig";

test("a 2.1 station answers DER control and aFRR requests per R04 and Q08.FR.11", async () => {
  const rig = await Rig.create({ version: "2.1" });
  try {
    const answer = async (action: string, payload: object) =>
      (await rig.csms.call(action, payload)).payload;
    expect(await answer("GetDERControl", { requestId: 7 })).toEqual({
      status: "NotFound",
    });
    expect(
      await answer("GetDERControl", { requestId: 8, controlType: "FreqDroop" }),
    ).toEqual({ status: "NotSupported" });
    expect(
      await answer("ClearDERControl", { isDefault: false, controlId: "c1" }),
    ).toEqual({ status: "NotFound" });
    expect(await answer("ClearDERControl", { isDefault: true })).toEqual({
      status: "Accepted",
    });
    expect(
      await answer("AFRRSignal", {
        timestamp: new Date().toISOString(),
        signal: 1,
      }),
    ).toEqual({
      status: "Rejected",
      statusInfo: { reasonCode: "NoSignalWattCurve" },
    });
  } finally {
    await rig.dispose();
  }
});
