import { describe, expect, it } from "vitest";
import {
  handleCancelReservationV201,
  handleChangeAvailabilityV201,
  handleReserveNowV201,
  handleResetV201,
  handleTriggerMessageV201,
  handleUnlockConnectorV201,
} from "../coreControlV201";
import { StationTopology } from "../../../../domain/topology/StationTopology";

describe("core-control v201 handlers", () => {
  // ClearCache reads the charge point (#452): see clearCacheV201.test.ts.
  it("returns schema-valid ack statuses", () => {
    const cases = [
      ["Reset", handleResetV201, "Accepted"],
      ["ChangeAvailability", handleChangeAvailabilityV201, "Accepted"],
      ["UnlockConnector", handleUnlockConnectorV201, "Unlocked"],
      ["TriggerMessage", handleTriggerMessageV201, "Accepted"],
      ["ReserveNow", handleReserveNowV201, "Accepted"],
      ["CancelReservation", handleCancelReservationV201, "Accepted"],
    ] as const;

    for (const [action, handler, status] of cases) {
      expect(handler(), action).toEqual({ response: { status } });
    }
  });
});

describe("TriggerMessage(BootNotification) (F06.FR.17)", () => {
  const payload = { requestedMessage: "BootNotification" };
  const ctx = (bootAccepted?: () => boolean) => ({ bootAccepted }) as never;

  it("is Rejected, with nothing to send, after an Accepted boot", () => {
    const result = handleTriggerMessageV201(
      payload,
      ctx(() => true),
    );
    expect(result).toEqual({ response: { status: "Rejected" } });
  });

  it("stays Accepted while the boot is not Accepted", () => {
    const result = handleTriggerMessageV201(
      payload,
      ctx(() => false),
    );
    expect(result.response).toEqual({ status: "Accepted" });
    expect(result.afterResult).toBeDefined();
  });
});

// F06.FR.10: a message marked Accepted SHALL be sent. StatusNotification and
// MeterValues for an EVSE or connector the station does not have would send
// nothing (or another connector's status), so the answer is Rejected with the
// reason code of the unknown part.
describe("TriggerMessage for an unknown EVSE or connector (F06.FR.10)", () => {
  const sent: number[] = [];
  const ctx = {
    chargePoint: {
      topology: StationTopology.identity(2),
      connectors: new Map([
        [1, {}],
        [2, {}],
      ]),
      configuration: {
        meterValuesAlignedData: () => [],
        meterValuesSampledData: () => [],
      },
      sendCurrentStatusNotification: (id: number) => sent.push(id),
      sendMeterValue: (id: number) => sent.push(id),
    },
  } as never;
  const trigger = (
    requestedMessage: string,
    evse?: { id: number; connectorId?: number },
  ) =>
    handleTriggerMessageV201(
      { requestedMessage, ...(evse ? { evse } : {}) },
      ctx,
    );

  it.each(["StatusNotification", "MeterValues"])(
    "%s for an unknown EVSE is Rejected with UnknownEvse",
    (message) => {
      const result = trigger(message, { id: 9, connectorId: 1 });
      expect(result).toEqual({
        response: {
          status: "Rejected",
          statusInfo: {
            reasonCode: "UnknownEvse",
            additionalInfo: "EVSE 9 does not exist",
          },
        },
      });
    },
  );

  it("MeterValues for an unknown EVSE without connectorId is Rejected", () => {
    expect(trigger("MeterValues", { id: 9 }).response).toMatchObject({
      status: "Rejected",
      statusInfo: { reasonCode: "UnknownEvse" },
    });
  });

  it.each(["StatusNotification", "MeterValues"])(
    "%s for a connector the EVSE lacks is Rejected with UnknownConnectorId",
    (message) => {
      const result = trigger(message, { id: 1, connectorId: 5 });
      expect(result).toEqual({
        response: {
          status: "Rejected",
          statusInfo: {
            reasonCode: "UnknownConnectorId",
            additionalInfo: "EVSE 1 has no connector 5",
          },
        },
      });
    },
  );

  it("a known EVSE and connector stay Accepted and send for that connector", () => {
    sent.length = 0;
    const result = trigger("StatusNotification", { id: 2, connectorId: 1 });
    expect(result.response).toEqual({ status: "Accepted" });
    result.afterResult?.();
    expect(sent).toEqual([2]);
  });

  it("a whole-station MeterValues (EVSE 0) stays Accepted", () => {
    expect(trigger("MeterValues", { id: 0 }).response).toEqual({
      status: "Accepted",
    });
  });

  it("an EVSE is ignored where it is not relevant (F06.FR.03)", () => {
    expect(trigger("Heartbeat", { id: 9 }).response).toEqual({
      status: "Accepted",
    });
  });
});
