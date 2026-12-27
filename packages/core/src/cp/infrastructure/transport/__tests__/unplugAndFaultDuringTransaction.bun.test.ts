import { afterEach, describe, expect, it } from "bun:test";
import type { ChargePoint } from "../../../domain/charge-point/ChargePoint";
import { OCPPStatus } from "../../../domain/types/OcppTypes";
import { startMockCsms, type MockCsms, type OcppFrame } from "./mockCsms";
import {
  answerEverythingElse,
  bootedChargePoint,
  type StationOptions,
} from "./stationHarness";

const VERSIONS = ["OCPP-1.6J", "OCPP-2.0.1", "OCPP-2.1"] as const;
type Version = (typeof VERSIONS)[number];

/** Two connectors that share one EVSE: one vehicle at a time. */
const TWO_ON_ONE_EVSE: StationOptions = {
  connectors: 2,
  topology: { evses: [{ connectors: [{}, {}] }] },
};

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
});

/** What a CALL says about the connector or its transaction, in a few words. */
function brief(frame: OcppFrame): string[] {
  const body = frame[3] as Record<string, unknown>;
  switch (frame[2]) {
    case "StatusNotification":
      return [String(body.status ?? body.connectorStatus)];
    case "StopTransaction":
      return [`Stop ${String(body.reason ?? "")}`.trim()];
    case "TransactionEvent":
      return [
        `${String(body.eventType)} ${String(
          (body.transactionInfo as { stoppedReason?: string }).stoppedReason ??
            body.triggerReason,
        )}`,
      ];
    default:
      return [];
  }
}

/** A station with a transaction on connector 1; `said()` is what it sends from then on. */
async function charging(
  version: Version,
  settings: Record<string, string> = {},
  options: StationOptions = {},
): Promise<{ cp: ChargePoint; said: () => Promise<string[]> }> {
  const csms: MockCsms = startMockCsms();
  cleanups.push(() => csms.stop());
  const cp = await bootedChargePoint(csms, `CP-${version}`, version, options);
  cleanups.push(() => cp.disconnect());
  for (const [key, value] of Object.entries(settings)) {
    cp.configuration.applyChange(key, value);
  }
  cleanups.push(
    answerEverythingElse(csms, ["Authorize", "StartTransaction"]) as () => void,
  );
  const v16 = version === "OCPP-1.6J";
  // 2.x: the card first. With the cable first the status would stay Preparing
  // (v201StartCharging.bun.test.ts).
  if (v16) cp.evPlugIn(1);
  const started = cp.startTransaction("TAG", 1);
  const accepted = { status: "Accepted" };
  const authorize = await csms.waitForCall("Authorize");
  csms.replyCallResult(
    authorize.messageId,
    v16 ? { idTagInfo: accepted } : { idTokenInfo: accepted },
  );
  if (v16) {
    const start = await csms.waitForCall("StartTransaction");
    csms.replyCallResult(start.messageId, {
      transactionId: 7,
      idTagInfo: accepted,
    });
  }
  await started;
  if (!v16) cp.evPlugIn(1);
  await Bun.sleep(50);
  expect(cp.getConnector(1)!.status).toBe(OCPPStatus.Charging);
  const from = csms.received.length;
  return {
    cp,
    said: async () => {
      await Bun.sleep(80); // the answers have arrived and had their effect
      return csms.received
        .slice(from)
        .filter((frame) => frame[0] === 2)
        .flatMap(brief);
    },
  };
}

/**
 * A vehicle that has stopped asking for energy and is then unplugged ends its
 * transaction like any other (1.6 §4.9 and StopTransactionOnEVSideDisconnect;
 * 2.x E09).
 */
describe("unplug of a vehicle that no longer asks for energy", () => {
  it.each([
    [
      "OCPP-1.6J" as const,
      ["SuspendedEV", "Stop EVDisconnected", "Finishing", "Available"],
    ],
    [
      "OCPP-2.0.1" as const,
      [
        "Occupied",
        "Updated ChargingStateChanged",
        "Ended EVDisconnected",
        "Occupied",
        "Available",
      ],
    ],
    [
      "OCPP-2.1" as const,
      [
        "Occupied",
        "Updated ChargingStateChanged",
        "Ended EVDisconnected",
        "Occupied",
        "Available",
      ],
    ],
  ])("%s: ends the transaction, once", async (version, wire) => {
    const { cp, said } = await charging(version);
    cp.evSetReady(1, false);
    cp.evDisconnected(1);
    cp.evDisconnected(1);
    expect(await said()).toEqual(wire);
    expect(cp.getConnector(1)!.hasRunningTransaction).toBe(false);
  });

  it("1.6 with StopTransactionOnEVSideDisconnect=false: keeps it and repeats nothing", async () => {
    const { cp, said } = await charging("OCPP-1.6J", {
      StopTransactionOnEVSideDisconnect: "false",
    });
    cp.evSetReady(1, false);
    cp.evDisconnected(1);
    expect(await said()).toEqual(["SuspendedEV"]);
    expect(cp.getConnector(1)!.hasRunningTransaction).toBe(true);
  });
});

/**
 * Faulted is left when the fault is resolved (1.6 §4.9; 2.x G01, N07): neither
 * the end of the transaction nor its answer makes the connector available.
 */
describe.each(VERSIONS)("fault during a transaction, %s", (version) => {
  const v16 = version === "OCPP-1.6J";
  const stopped = (reason: string) =>
    v16 ? `Stop ${reason}` : `Ended ${reason}`;

  it("goes to Faulted and stays there until the fault is cleared", async () => {
    const { cp, said } = await charging(version);
    cp.faults.raise({ connectorId: 1, errorCode: "InternalError" });
    cp.evDisconnected(1);
    const wire = [stopped("Other"), v16 ? "Finishing" : "Occupied", "Faulted"];
    expect(await said()).toEqual(wire);
    expect(cp.getConnector(1)!.status).toBe(OCPPStatus.Faulted);
    cp.faults.clear({ connectorId: 1 });
    expect(await said()).toEqual([...wire, "Available"]);
  });

  it("a transaction that outlives the fault ends without a change of status", async () => {
    const { cp, said } = await charging(version);
    cp.faults.raise({
      connectorId: 1,
      errorCode: "InternalError",
      interruptCharging: false,
    });
    cp.stopTransaction(1, "Local");
    // 1.6: Local is the default reason and is left out.
    const wire = ["Faulted", v16 ? "Stop" : stopped("Local")];
    expect(await said()).toEqual(wire);
    cp.faults.clear({ connectorId: 1 });
    expect(await said()).toEqual([...wire, "Available"]);
  });

  it("frees the EVSE for its other connector once the vehicle is gone", async () => {
    const { cp } = await charging(version, {}, TWO_ON_ONE_EVSE);
    cp.faults.raise({
      connectorId: 1,
      errorCode: "InternalError",
      interruptCharging: false,
    });
    cp.stopTransaction(1, "Local");
    cp.evDisconnected(1);
    expect(cp.getConnector(1)!.status).toBe(OCPPStatus.Faulted);
    cp.evPlugIn(2);
    expect(cp.getConnector(2)!.status).toBe(OCPPStatus.Preparing);
  });

  it("takes a scheduled Inoperative, and is Unavailable after the fault", async () => {
    const { cp, said } = await charging(version);
    cp.faults.raise({
      connectorId: 1,
      errorCode: "InternalError",
      interruptCharging: false,
    });
    cp.getConnector(1)!.scheduledAvailability = "Inoperative";
    cp.stopTransaction(1, "Local");
    const wire = ["Faulted", v16 ? "Stop" : stopped("Local")];
    expect(await said()).toEqual(wire);
    expect(cp.getConnector(1)!.availability).toBe("Inoperative");
    cp.faults.clear({ connectorId: 1 });
    expect(await said()).toEqual([...wire, "Unavailable"]);
  });
});
