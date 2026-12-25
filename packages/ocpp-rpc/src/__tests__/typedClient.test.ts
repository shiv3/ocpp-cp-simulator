// #1074: the typed per-version clients over RpcEndpoint. The runtime tests
// show the typed layer forwards frames unchanged; the `typeChecks*`
// functions are never run: `tsc -b` (the typecheck CI job) fails if a
// `@ts-expect-error` below stops being an error or an `expectTypeOf` stops
// holding.
import { describe, expect, expectTypeOf, it } from "vitest";

import {
  OCPP16_RPC_DIALECT,
  OCPP21_RPC_DIALECT,
  OCPP2X_RPC_DIALECT,
  RpcEndpoint,
  RpcHandlerError,
  chargingStationClientV16,
  chargingStationClientV201,
  chargingStationClientV21,
  csmsClientV16,
  csmsClientV201,
  csmsClientV21,
  ocppSchemaValidator,
  type ChargingStationClientV16,
  type ChargingStationClientV201,
  type ChargingStationClientV21,
  type CsmsClientV16,
  type CsmsClientV201,
  type CsmsClientV21,
  type RpcDialect,
  type RpcProtocolProblem,
  type RpcValidator,
} from "@ocpp-cp-simulator/ocpp-rpc/index";
import type {
  BootNotificationResponseV16,
  BootNotificationResponseV201,
  DataTransferResponseV16,
  HeartbeatRequestV16,
  NotifyPeriodicEventStreamRequestV21,
  RemoteStartTransactionRequestV16,
  RequestStartTransactionResponseV21,
} from "@ocpp-cp-simulator/ocpp/index";

interface Wire {
  readonly cs: RpcEndpoint;
  readonly csms: RpcEndpoint;
  readonly frames: string[];
  readonly problems: RpcProtocolProblem[];
}

/** A station and a CSMS endpoint whose `send` feeds the other's `receive`. */
function pair(dialect: RpcDialect, validate?: RpcValidator): Wire {
  const frames: string[] = [];
  const problems: RpcProtocolProblem[] = [];
  const make = (prefix: string, peer: () => RpcEndpoint): RpcEndpoint => {
    let n = 0;
    return new RpcEndpoint({
      dialect,
      validate,
      callTimeoutMs: 1_000,
      nextMessageId: () => `${prefix}-${++n}`,
      send: (frame) => {
        frames.push(frame);
        queueMicrotask(() => peer().receive(frame));
      },
      onProtocolError: (problem) => problems.push(problem),
    });
  };
  // eslint-disable-next-line prefer-const -- each side closes over the other
  let csms: RpcEndpoint;
  const cs = make("cs", () => csms);
  csms = make("csms", () => cs);
  return { cs, csms, frames, problems };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const CURRENT_TIME = "2026-12-24T00:00:00.000Z";

describe("typed RPC clients", () => {
  it("1.6: both directions round-trip and the frames are those of RpcEndpoint", async () => {
    const wire = pair(OCPP16_RPC_DIALECT, ocppSchemaValidator("1.6"));
    const station = chargingStationClientV16(wire.cs);
    const csms = csmsClientV16(wire.csms);
    const seen: RemoteStartTransactionRequestV16[] = [];

    csms.handle("BootNotification", (request, context) => {
      expect(context).toEqual({
        messageId: "cs-1",
        action: "BootNotification",
      });
      expect(request.chargePointVendor).toBe("Vendor");
      return { status: "Accepted", currentTime: CURRENT_TIME, interval: 300 };
    });
    station.handle("RemoteStartTransaction", async (request) => {
      seen.push(request);
      return { status: "Accepted" };
    });

    const boot = await station.call("BootNotification", {
      chargePointVendor: "Vendor",
      chargePointModel: "Model",
    });
    expect(boot.interval).toBe(300);
    await expect(
      csms.call("RemoteStartTransaction", { idTag: "TAG" }),
    ).resolves.toEqual({ status: "Accepted" });
    expect(seen).toEqual([{ idTag: "TAG" }]);

    // Byte for byte what the untyped endpoint writes.
    expect(wire.frames).toEqual([
      '[2,"cs-1","BootNotification",{"chargePointVendor":"Vendor","chargePointModel":"Model"}]',
      `[3,"cs-1",{"status":"Accepted","currentTime":"${CURRENT_TIME}","interval":300}]`,
      '[2,"csms-1","RemoteStartTransaction",{"idTag":"TAG"}]',
      '[3,"csms-1",{"status":"Accepted"}]',
    ]);
    expect(wire.problems).toEqual([]);
  });

  it("2.0.1: DataTransfer is typed both ways and a handler error stays a CALLERROR", async () => {
    const wire = pair(OCPP2X_RPC_DIALECT, ocppSchemaValidator("2.0.1"));
    const station = chargingStationClientV201(wire.cs);
    const csms = csmsClientV201(wire.csms);

    station.handle("DataTransfer", () => {
      throw new RpcHandlerError("NotSupported", "no vendor extension");
    });
    csms.handle("DataTransfer", ({ vendorId }) => ({
      status: vendorId === "acme" ? "Accepted" : "UnknownVendorId",
    }));

    await expect(
      station.call("DataTransfer", { vendorId: "acme" }),
    ).resolves.toEqual({ status: "Accepted" });
    await expect(
      csms.call("DataTransfer", { vendorId: "acme" }),
    ).rejects.toMatchObject({
      name: "RpcCallError",
      errorCode: "NotSupported",
    });
  });

  it("2.1: the station's SEND reaches the CSMS's typed send handler", async () => {
    const wire = pair(OCPP21_RPC_DIALECT, ocppSchemaValidator("2.1"));
    const station = chargingStationClientV21(wire.cs);
    const csms = csmsClientV21(wire.csms);
    const seen: NotifyPeriodicEventStreamRequestV21[] = [];
    csms.handleSend("NotifyPeriodicEventStream", (request) => {
      seen.push(request);
    });

    const request: NotifyPeriodicEventStreamRequestV21 = {
      id: 1,
      pending: 0,
      basetime: CURRENT_TIME,
      data: [{ t: 0, v: "1" }],
    };
    expect(station.send("NotifyPeriodicEventStream", request)).toBe("cs-1");
    await flush();
    expect(seen).toEqual([request]);
    expect(wire.problems).toEqual([]);
  });

  it("keeps the endpoint it wraps", () => {
    const wire = pair(OCPP16_RPC_DIALECT);
    expect(chargingStationClientV16(wire.cs).endpoint).toBe(wire.cs);
    expect(typeof typeChecksV16).toBe("function");
    expect(typeof typeChecksV201).toBe("function");
    expect(typeof typeChecksV21).toBe("function");
  });
});

function typeChecksV16(
  station: ChargingStationClientV16,
  csms: CsmsClientV16,
): void {
  expectTypeOf(
    station.call("BootNotification", {
      chargePointVendor: "V",
      chargePointModel: "M",
    }),
  ).resolves.toEqualTypeOf<BootNotificationResponseV16>();
  expectTypeOf(
    csms.call("DataTransfer", { vendorId: "v" }),
  ).resolves.toEqualTypeOf<DataTransferResponseV16>();
  expectTypeOf(station.call)
    .parameter(0)
    .toEqualTypeOf<
      | "Authorize"
      | "BootNotification"
      | "DataTransfer"
      | "DiagnosticsStatusNotification"
      | "FirmwareStatusNotification"
      | "Heartbeat"
      | "LogStatusNotification"
      | "MeterValues"
      | "SecurityEventNotification"
      | "SignCertificate"
      | "SignedFirmwareStatusNotification"
      | "StartTransaction"
      | "StatusNotification"
      | "StopTransaction"
    >();

  // @ts-expect-error -- a CSMS-initiated action is not a station CALL
  void station.call("RemoteStartTransaction", { idTag: "T" });
  // @ts-expect-error -- not a 1.6 action (2.0.1 name)
  void csms.call("RequestStartTransaction", { idToken: {} });
  // @ts-expect-error -- chargePointModel is required
  void station.call("BootNotification", { chargePointVendor: "V" });
  // @ts-expect-error -- idTag is a string
  void csms.call("RemoteStartTransaction", { idTag: 1 });
  // @ts-expect-error -- the station does not answer BootNotification
  station.handle("BootNotification", () => ({}));
  // @ts-expect-error -- the CSMS does not answer Reset
  csms.handle("Reset", () => ({ status: "Accepted" }));
  // @ts-expect-error -- "Maybe" is not a RemoteStartTransaction status
  station.handle("RemoteStartTransaction", () => ({ status: "Maybe" }));
  csms.handle("Heartbeat", async (request) => {
    expectTypeOf(request).toEqualTypeOf<HeartbeatRequestV16>();
    return { currentTime: CURRENT_TIME };
  });
  // @ts-expect-error -- the answer misses currentTime
  csms.handle("Heartbeat", () => ({}));
  // @ts-expect-error -- 1.6 has no SEND
  station.send("NotifyPeriodicEventStream", {});
  // @ts-expect-error -- 1.6 has no SEND
  csms.handleSend("NotifyPeriodicEventStream", () => undefined);
}

function typeChecksV201(
  station: ChargingStationClientV201,
  csms: CsmsClientV201,
): void {
  expectTypeOf(
    station.call("BootNotification", {
      chargingStation: { model: "M", vendorName: "V" },
      reason: "PowerUp",
    }),
  ).resolves.toEqualTypeOf<BootNotificationResponseV201>();
  station.handle("RequestStartTransaction", (request, context) => {
    expectTypeOf(request.idToken.idToken).toEqualTypeOf<string>();
    expectTypeOf(context.action).toEqualTypeOf<"RequestStartTransaction">();
    return { status: "Accepted" };
  });
  csms.handle("TransactionEvent", () => ({}));

  // @ts-expect-error -- 1.6 action name, not in 2.0.1
  void station.call("StartTransaction", {});
  const box = { model: "M", vendorName: "V" };
  // @ts-expect-error -- "x" is not a BootReason
  void station.call("BootNotification", { chargingStation: box, reason: "x" });
  // @ts-expect-error -- the CSMS does not send TransactionEvent
  void csms.call("TransactionEvent", {});
  // @ts-expect-error -- a 2.1 action
  void csms.call("SetDERControl", {});
  // @ts-expect-error -- the station answers Reset with a ResetStatus
  station.handle("Reset", () => ({ status: "Done" }));
  // @ts-expect-error -- 2.0.1 has no SEND
  station.send("NotifyPeriodicEventStream", {});
}

function typeChecksV21(
  station: ChargingStationClientV21,
  csms: CsmsClientV21,
): void {
  expectTypeOf(
    csms.call("RequestStartTransaction", {
      idToken: { idToken: "T", type: "ISO14443" },
      remoteStartId: 1,
    }),
  ).resolves.toEqualTypeOf<RequestStartTransactionResponseV21>();
  station.handle("SetDERControl", () => ({ status: "Accepted" }));
  csms.handle("VatNumberValidation", ({ vatNumber }) => ({
    vatNumber,
    status: "Accepted",
  }));
  expectTypeOf(station.send)
    .parameter(0)
    .toEqualTypeOf<"NotifyPeriodicEventStream">();
  expectTypeOf(station.send)
    .parameter(1)
    .toEqualTypeOf<NotifyPeriodicEventStreamRequestV21>();

  // @ts-expect-error -- a SEND is not a CALL
  void station.call("NotifyPeriodicEventStream", {});
  // @ts-expect-error -- the CSMS sends no SEND
  csms.send("NotifyPeriodicEventStream", {});
  // @ts-expect-error -- the station takes no SEND
  station.handleSend("NotifyPeriodicEventStream", () => undefined);
  // @ts-expect-error -- pending is required
  station.send("NotifyPeriodicEventStream", {
    id: 1,
    basetime: "",
    data: [{ t: 0, v: "" }],
  });
  // @ts-expect-error -- the station does not send SetDERControl
  void station.call("SetDERControl", {});
  // @ts-expect-error -- the CSMS does not answer AFRRSignal
  csms.handle("AFRRSignal", () => ({ status: "Accepted" }));
}
