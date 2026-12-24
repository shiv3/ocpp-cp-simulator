import { describe, expect, it } from "bun:test";
import { Rig } from "../../../../test/goldenWire/rig";
import type { ChargePointTransportOptions } from "../../../domain/charge-point/ChargePointTypes";
import { OCPPStatus } from "../../../domain/types/OcppTypes";

/** What the station says after `run`, one word per frame: the 2.x status of
 *  a StatusNotification, or the type and chargingState of an event. */
async function said(
  run: (rig: Rig, step: () => Promise<void>) => Promise<void>,
  transportOptions?: ChargePointTransportOptions,
): Promise<string[]> {
  const rig = await Rig.create({
    version: "2.0.1",
    transportOptions,
  });
  try {
    const from = rig.csms.mark();
    await run(rig, () => {
      // The step has not reached the wire yet.
      rig.csms.noteActivity();
      return rig.csms.settle();
    });
    return rig.frames.slice(from).flatMap((frame) => {
      if (frame.dir !== "CP>") return [];
      const payload = frame.payload as {
        connectorStatus?: string;
        eventType?: string;
        transactionInfo?: { chargingState?: string };
      };
      if (frame.action === "StatusNotification") {
        return [String(payload.connectorStatus)];
      }
      return frame.action === "TransactionEvent"
        ? [`${payload.eventType} ${payload.transactionInfo?.chargingState}`]
        : [];
    });
  } finally {
    await rig.dispose();
  }
}

const session = async (rig: Rig, step: () => Promise<void>) => {
  rig.cp.evPlugIn(1);
  await step();
  await rig.cp.startTransaction("TAG", 1);
  await step();
  for (const status of [
    OCPPStatus.Charging,
    OCPPStatus.SuspendedEVSE,
    OCPPStatus.Charging,
  ]) {
    rig.cp.updateConnectorStatus(1, status);
    await step();
  }
};

describe("2.x status and chargingState reports", () => {
  it("reports every change by default, also one that repeats Occupied", async () => {
    const byDefault = await said(session);
    expect(byDefault).toEqual([
      "Occupied",
      "Started Charging",
      "Occupied",
      "Occupied",
      "Updated SuspendedEVSE",
      "Occupied",
      "Updated Charging",
    ]);
    expect(await said(session, { ocpp2StatusCadence: "everyChange" })).toEqual(
      byDefault,
    );
  });

  it("newValueOnly: a repeated Occupied is not sent, the chargingState is", async () => {
    expect(await said(session, { ocpp2StatusCadence: "newValueOnly" })).toEqual(
      [
        "Occupied",
        "Started Charging",
        "Updated SuspendedEVSE",
        "Updated Charging",
      ],
    );
  });

  it("newValueOnly: a status written again on purpose is sent", async () => {
    expect(
      await said(
        async (rig, step) => {
          rig.cp.updateConnectorStatus(1, OCPPStatus.Available);
          await step();
          rig.cp.sendCurrentStatusNotification(1);
          await step();
        },
        { ocpp2StatusCadence: "newValueOnly" },
      ),
    ).toEqual(["Available", "Available"]);
  });

  it("a raw status announces a chargingState only when it is asked to", async () => {
    const raw = (suppress?: boolean) =>
      said(async (rig, step) => {
        rig.cp.evPlugIn(1);
        await step();
        await rig.cp.startTransaction("TAG", 1);
        await step();
        rig.cp.sendStatusNotificationRaw(1, OCPPStatus.SuspendedEV, {
          suppressChargingStateTransactionEvent: suppress,
        });
        await step();
      });
    const before = ["Occupied", "Started Charging"];
    expect(await raw()).toEqual([...before, "Occupied"]);
    expect(await raw(true)).toEqual([...before, "Occupied"]);
    expect(await raw(false)).toEqual([
      ...before,
      "Occupied",
      "Updated SuspendedEV",
    ]);
  });
});
