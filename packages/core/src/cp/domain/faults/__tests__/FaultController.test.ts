import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChargePoint } from "../../charge-point/ChargePoint";
import { makeChargePoint } from "../../charge-point/__tests__/chargePointFixtures";
import { OCPPStatus } from "../../types/OcppTypes";
import type { FaultError } from "../FaultTypes";
import {
  clearFaultCommand,
  listFaultsCommand,
  raiseFaultCommand,
} from "../faultCommands";
import { MREC_TABLE, MREC_VENDOR_ID, mrecById } from "../mrec";
import { payloadGuard } from "../../../shared/ocppPayloads";

const isValidNotifyEventRequestV201 = payloadGuard(
  "2.0.1",
  "NotifyEvent",
  "request",
);
const isValidNotifyEventRequestV21 = payloadGuard(
  "2.1",
  "NotifyEvent",
  "request",
);

/** #1154: stateful faults, per connector, reported per OCPP version. */

interface Seen {
  status: {
    connectorId: number;
    status: string;
    opts: Record<string, unknown>;
  }[];
  frames: { action: string; payload: Record<string, unknown> }[];
}

const built: ChargePoint[] = [];

function build(version: string, connectorCount = 2): [ChargePoint, Seen] {
  const cp = makeChargePoint({
    id: "cp-1154",
    ocppVersion: version,
    connectorCount,
  });
  built.push(cp);
  cp.events.on("error", () => undefined);
  cp.configuration.applyChange("AuthorizeBeforeLocalStart", "false");
  const seen: Seen = { status: [], frames: [] };
  const outbox = cp["_outbox"];
  const real = outbox.publish.bind(outbox) as (e: unknown) => void;
  vi.spyOn(outbox, "publish").mockImplementation(((e: {
    kind: string;
    connectorId?: number;
    status?: string;
    details?: Record<string, unknown>;
  }) => {
    if (e.kind === "connectorStatus") {
      seen.status.push({
        connectorId: e.connectorId as number,
        status: e.status as string,
        opts: Object.fromEntries(
          Object.entries(e.details ?? {}).filter(
            ([key, value]) =>
              value !== undefined &&
              ["errorCode", "info", "vendorErrorCode"].includes(key),
          ),
        ),
      });
    }
    return real(e);
  }) as never);
  if (version.startsWith("OCPP-2")) {
    const handler = cp["_messageHandler"] as unknown as {
      send: (action: string, id: string, payload: unknown) => void;
      _webSocket: { isConnected: () => boolean };
    };
    vi.spyOn(handler._webSocket, "isConnected").mockReturnValue(true);
    vi.spyOn(handler, "send").mockImplementation((action, _id, payload) => {
      seen.frames.push({ action, payload: payload as Record<string, unknown> });
    });
  }
  return [cp, seen];
}

afterEach(() => {
  for (const cp of built.splice(0)) cp.dispose();
  vi.restoreAllMocks();
});

describe("MREC table", () => {
  it("has unique ids, CXnnn tech codes and a 1.6 error code each", () => {
    expect(new Set(MREC_TABLE.map((e) => e.id)).size).toBe(MREC_TABLE.length);
    for (const entry of MREC_TABLE) {
      expect(entry.techCode).toBe(`CX${String(entry.id).padStart(3, "0")}`);
      expect(entry.errorCode).not.toBe("NoError");
    }
    expect(mrecById(1)).toMatchObject({
      name: "ConnectorLockFailure",
      techCode: "CX001",
      errorCode: "ConnectorLockFailure",
    });
    expect(mrecById(8)?.errorCode).toBe("OtherError");
    // Not in the verified table: left out rather than guessed.
    for (const id of [7, 9, 12, 13, 16, 21, 27]) {
      expect(mrecById(id)).toBeUndefined();
    }
    expect(MREC_VENDOR_ID).toBe("https://chargex.inl.gov");
  });
});

describe("faults on OCPP 1.6", () => {
  it("raises a fault: Faulted with errorCode and vendorErrorCode, then clears to the free status", () => {
    const [cp, seen] = build("OCPP-1.6J");
    cp.updateConnectorStatus(1, OCPPStatus.Available);
    seen.status.length = 0;

    const raised = cp.faults.raise({
      connectorId: 1,
      mrec: 2,
      info: "RCD trip",
    });
    expect(raised.alreadyActive).toBe(false);
    expect(cp.getConnector(1)?.status).toBe(OCPPStatus.Faulted);
    expect(seen.status).toEqual([
      {
        connectorId: 1,
        status: "Faulted",
        opts: {
          errorCode: "GroundFailure",
          info: "RCD trip",
          vendorErrorCode: "CX002",
        },
      },
    ]);
    // The other connector is untouched.
    expect(cp.getConnector(2)?.status).not.toBe(OCPPStatus.Faulted);

    seen.status.length = 0;
    const cleared = cp.faults.clear({ faultId: raised.fault.faultId });
    expect(cleared).toHaveLength(1);
    expect(cp.faults.list()).toEqual([]);
    expect(cp.getConnector(1)?.status).toBe(OCPPStatus.Available);
    expect(seen.status).toEqual([
      { connectorId: 1, status: "Available", opts: { errorCode: "NoError" } },
    ]);
  });

  it("keeps the connector Faulted while one of two overlapping faults remains, and re-announces the remaining error", () => {
    const [cp, seen] = build("OCPP-1.6J");
    cp.updateConnectorStatus(1, OCPPStatus.Available);
    const a = cp.faults.raise({ connectorId: 1, mrec: 3 });
    const b = cp.faults.raise({ connectorId: 1, mrec: 5 });
    seen.status.length = 0;

    // The latest fault (b, OverVoltage) was the one reported; clear it.
    cp.faults.clear({ faultId: b.fault.faultId });
    expect(cp.getConnector(1)?.status).toBe(OCPPStatus.Faulted);
    expect(seen.status).toEqual([
      {
        connectorId: 1,
        status: "Faulted",
        opts: { errorCode: "HighTemperature", vendorErrorCode: "CX003" },
      },
    ]);

    seen.status.length = 0;
    cp.faults.clear({ faultId: a.fault.faultId });
    expect(cp.getConnector(1)?.status).toBe(OCPPStatus.Available);
    expect(cp.getConnector(1)?.currentErrorCode).toBe("NoError");
    expect(seen.status).toHaveLength(1);
  });

  it("treats the same fault raised twice as one", () => {
    const [cp, seen] = build("OCPP-1.6J");
    const first = cp.faults.raise({ connectorId: 1, mrec: 4 });
    seen.status.length = 0;
    const again = cp.faults.raise({ connectorId: 1, mrec: 4 });
    expect(again.alreadyActive).toBe(true);
    expect(again.fault.faultId).toBe(first.fault.faultId);
    expect(seen.status).toEqual([]);
    expect(cp.faults.list()).toHaveLength(1);
  });

  it("interrupts a running transaction, and does not resume it on clear", async () => {
    const [cp] = build("OCPP-1.6J");
    await cp.startTransaction("TAG-1", 1);
    cp.updateConnectorStatus(1, OCPPStatus.Charging);
    expect(cp.getConnector(1)?.hasRunningTransaction).toBe(true);

    const raised = cp.faults.raise({ connectorId: 1, mrec: 8 });
    expect(raised.transactionStopped).toBe(true);
    expect(cp.getConnector(1)?.hasRunningTransaction).toBe(false);
    expect(cp.getConnector(1)?.status).toBe(OCPPStatus.Faulted);

    cp.faults.clear({ all: true });
    expect(cp.getConnector(1)?.hasRunningTransaction).toBe(false);
    expect(cp.getConnector(1)?.status).not.toBe(OCPPStatus.Faulted);
  });

  it("a warning reports the error under the connector's own status and blocks nothing", async () => {
    const [cp, seen] = build("OCPP-1.6J");
    await cp.startTransaction("TAG-1", 1);
    cp.updateConnectorStatus(1, OCPPStatus.Charging);
    seen.status.length = 0;

    const raised = cp.faults.raise({
      connectorId: 1,
      errorCode: "EVCommunicationError",
      severity: "warning",
    });
    expect(raised.transactionStopped).toBe(false);
    expect(cp.getConnector(1)?.hasRunningTransaction).toBe(true);
    expect(cp.getConnector(1)?.status).toBe(OCPPStatus.Charging);
    expect(seen.status).toEqual([
      {
        connectorId: 1,
        status: "Charging",
        opts: { errorCode: "EVCommunicationError" },
      },
    ]);

    seen.status.length = 0;
    cp.faults.clear({ connectorId: 1 });
    expect(seen.status).toEqual([
      { connectorId: 1, status: "Charging", opts: { errorCode: "NoError" } },
    ]);
  });

  it("a station fault is reported on connector 0 and leaves the connectors alone", () => {
    const [cp, seen] = build("OCPP-1.6J");
    cp.updateConnectorStatus(1, OCPPStatus.Available);
    seen.status.length = 0;
    cp.faults.raise({ mrec: 15 });
    expect(seen.status).toEqual([
      {
        connectorId: 0,
        status: "Faulted",
        opts: { errorCode: "OtherError", vendorErrorCode: "CX015" },
      },
    ]);
    expect(cp.getConnector(1)?.status).toBe(OCPPStatus.Available);
    seen.status.length = 0;
    cp.faults.clear({ connectorId: 0 });
    expect(seen.status).toHaveLength(1);
    expect(seen.status[0]).toMatchObject({
      connectorId: 0,
      opts: { errorCode: "NoError" },
    });
  });

  it("refuses bad requests with typed errors", () => {
    const [cp] = build("OCPP-1.6J");
    const code = (op: () => unknown) => {
      try {
        op();
      } catch (err) {
        return (err as FaultError).code;
      }
      return undefined;
    };
    expect(code(() => cp.faults.raise({ connectorId: 9, mrec: 1 }))).toBe(
      "unknown_connector",
    );
    expect(code(() => cp.faults.raise({ connectorId: 1, mrec: 7 }))).toBe(
      "unknown_mrec",
    );
    expect(code(() => cp.faults.raise({ connectorId: 1 }))).toBe(
      "no_fault_code",
    );
    expect(
      code(() => cp.faults.raise({ connectorId: 1, errorCode: "NoError" })),
    ).toBe("no_fault_code");
    expect(code(() => cp.faults.clear({}))).toBe("no_selector");
    expect(code(() => cp.faults.clear({ faultId: "nope" }))).toBe(
      "fault_not_found",
    );
    cp.faults.raise({ connectorId: 1, mrec: 1, faultId: "x" });
    expect(
      code(() => cp.faults.raise({ connectorId: 1, mrec: 2, faultId: "x" })),
    ).toBe("duplicate_fault_id");
  });

  it("answers through the command wrappers with ok / error", () => {
    const [cp] = build("OCPP-1.6J");
    expect(raiseFaultCommand(cp, { connectorId: 1, mrec: 1 })).toMatchObject({
      ok: true,
      alreadyActive: false,
    });
    expect(raiseFaultCommand(cp, { connectorId: 5, mrec: 1 })).toEqual({
      ok: false,
      error: "unknown_connector",
    });
    expect(listFaultsCommand(cp)).toMatchObject({ ok: true });
    expect(clearFaultCommand(cp, { all: true })).toMatchObject({ ok: true });
    cp.powerLoss();
    expect(raiseFaultCommand(cp, { connectorId: 1, mrec: 1 })).toEqual({
      ok: false,
      error: "powered_off",
    });
  });

  it("refuses an OCPP-S charge point", () => {
    const [cp] = build("OCPP-1.6S");
    expect(raiseFaultCommand(cp, { connectorId: 1, mrec: 1 })).toEqual({
      ok: false,
      error: "unsupported_transport",
    });
  });
});

describe.each([
  { version: "OCPP-2.0.1", valid: isValidNotifyEventRequestV201 },
  { version: "OCPP-2.1", valid: isValidNotifyEventRequestV21 },
])("faults on $version", ({ version, valid }) => {
  const notify = (seen: Seen) =>
    seen.frames.filter((f) => f.action === "NotifyEvent");

  it("reports a raised and a cleared fault as a hardwired NotifyEvent, with unique eventIds", () => {
    const [cp, seen] = build(version);
    const raised = cp.faults.raise({ connectorId: 1, mrec: 1, info: "latch" });
    expect(cp.getConnector(1)?.status).toBe(OCPPStatus.Faulted);

    const events = notify(seen);
    expect(events).toHaveLength(1);
    expect(valid(events[0].payload)).toBe(true);
    const first = (events[0].payload.eventData as Record<string, unknown>[])[0];
    expect(first).toMatchObject({
      trigger: "Alerting",
      eventNotificationType: "HardWiredNotification",
      actualValue: "true",
      techCode: "CX001",
      techInfo: "latch",
      component: { name: "Connector", evse: { id: 1, connectorId: 1 } },
      variable: { name: "Problem" },
    });
    expect(first.cleared).toBeUndefined();
    expect(first.variableMonitoringId).toBeUndefined();

    cp.faults.clear({ faultId: raised.fault.faultId });
    const after = notify(seen);
    expect(after).toHaveLength(2);
    expect(valid(after[1].payload)).toBe(true);
    const second = (after[1].payload.eventData as Record<string, unknown>[])[0];
    expect(second).toMatchObject({ actualValue: "false", cleared: true });
    expect(second.eventId).not.toBe(first.eventId);
    // The connector status goes out as StatusNotification, without an error.
    const statuses = seen.frames.filter(
      (f) => f.action === "StatusNotification",
    );
    expect(statuses.map((s) => s.payload.connectorStatus)).toEqual([
      "Faulted",
      "Available",
    ]);
    expect(statuses[0].payload).not.toHaveProperty("errorCode");
  });

  it("reports a station fault on the ChargingStation component", () => {
    const [cp, seen] = build(version);
    cp.faults.raise({ errorCode: "InternalError", vendorErrorCode: "V-1" });
    const first = (
      notify(seen)[0].payload.eventData as Record<string, unknown>[]
    )[0];
    expect(first).toMatchObject({
      component: { name: "ChargingStation" },
      techCode: "V-1",
    });
    expect(valid(notify(seen)[0].payload)).toBe(true);
    expect(
      seen.frames.filter((f) => f.action === "StatusNotification"),
    ).toEqual([]);
  });

  it("queues the NotifyEvent while offline and delivers it after Boot Accepted", async () => {
    const [cp, seen] = build(version);
    const handler = cp["_messageHandler"] as unknown as {
      _webSocket: { isConnected: () => boolean };
    };
    vi.spyOn(handler._webSocket, "isConnected").mockReturnValue(false);
    cp.faults.raise({ connectorId: 1, mrec: 6 });
    expect(notify(seen)).toEqual([]);

    vi.spyOn(handler._webSocket, "isConnected").mockReturnValue(true);
    cp.onBootNotificationResult({
      status: "Accepted",
      interval: 0,
      currentTime: new Date().toISOString(),
    });
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    const events = notify(seen);
    expect(events).toHaveLength(1);
    expect(
      (events[0].payload.eventData as Record<string, unknown>[])[0],
    ).toMatchObject({ techCode: "CX006", actualValue: "true" });
  });
});
