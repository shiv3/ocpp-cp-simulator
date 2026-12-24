import { describe, expect, it } from "vitest";
import { Outbox } from "../Outbox";
import type {
  DataTransferVendorRegistry,
  IChargePointMessageHandler,
} from "../IChargePointMessageHandler";
import type { BootNotification } from "../../types/OcppTypes";
import { OCPPStatus } from "../../types/OcppTypes";
import type { Transaction } from "../../connector/Transaction";
import type { TransactionLifecycleEvent } from "../TransactionLifecycleEvent";

type HandlerMethod = keyof IChargePointMessageHandler;

interface CallRecord {
  method: HandlerMethod;
  args: unknown[];
}

class FakeMessageHandler implements IChargePointMessageHandler {
  readonly calls: CallRecord[] = [];
  readonly dataTransferHandler: DataTransferVendorRegistry = {
    registerVendor: () => {},
    unregisterVendor: () => {},
  };

  private record(method: HandlerMethod, args: readonly unknown[]): void {
    this.calls.push({ method, args: [...args] });
  }

  sendBootNotification(
    ...args: Parameters<IChargePointMessageHandler["sendBootNotification"]>
  ): ReturnType<IChargePointMessageHandler["sendBootNotification"]> {
    this.record("sendBootNotification", args);
  }

  sendHeartbeat(): ReturnType<IChargePointMessageHandler["sendHeartbeat"]> {
    this.record("sendHeartbeat", []);
  }

  sendStatusNotification(
    ...args: Parameters<IChargePointMessageHandler["sendStatusNotification"]>
  ): ReturnType<IChargePointMessageHandler["sendStatusNotification"]> {
    this.record("sendStatusNotification", args);
  }

  authorize(
    ...args: Parameters<IChargePointMessageHandler["authorize"]>
  ): ReturnType<IChargePointMessageHandler["authorize"]> {
    this.record("authorize", args);
  }

  sendTransactionEvent(
    ...args: Parameters<IChargePointMessageHandler["sendTransactionEvent"]>
  ): ReturnType<IChargePointMessageHandler["sendTransactionEvent"]> {
    this.record("sendTransactionEvent", args);
  }

  sendChargingState(
    ...args: Parameters<
      NonNullable<IChargePointMessageHandler["sendChargingState"]>
    >
  ): void {
    this.record("sendChargingState", args);
  }

  sendTransactionUpdate(
    ...args: Parameters<IChargePointMessageHandler["sendTransactionUpdate"]>
  ): ReturnType<IChargePointMessageHandler["sendTransactionUpdate"]> {
    this.record("sendTransactionUpdate", args);
  }

  sendMeterValue(
    ...args: Parameters<IChargePointMessageHandler["sendMeterValue"]>
  ): ReturnType<IChargePointMessageHandler["sendMeterValue"]> {
    this.record("sendMeterValue", args);
  }

  sendDataTransfer(
    ...args: Parameters<IChargePointMessageHandler["sendDataTransfer"]>
  ): ReturnType<IChargePointMessageHandler["sendDataTransfer"]> {
    this.record("sendDataTransfer", args);
    return Promise.resolve({ status: "Accepted" });
  }

  sendOcppCall(
    ...args: Parameters<IChargePointMessageHandler["sendOcppCall"]>
  ): ReturnType<IChargePointMessageHandler["sendOcppCall"]> {
    this.record("sendOcppCall", args);
    return Promise.resolve({
      kind: "callResult",
      messageId: "m",
      sentFrame: "[]",
      payload: {},
    });
  }

  sendSecurityEventNotification(
    ...args: Parameters<
      IChargePointMessageHandler["sendSecurityEventNotification"]
    >
  ): ReturnType<IChargePointMessageHandler["sendSecurityEventNotification"]> {
    this.record("sendSecurityEventNotification", args);
    return Promise.resolve();
  }

  sendSignCertificate(): ReturnType<
    IChargePointMessageHandler["sendSignCertificate"]
  > {
    this.record("sendSignCertificate", []);
    return Promise.resolve();
  }

  sendDiagnosticsStatusNotification(
    ...args: Parameters<
      IChargePointMessageHandler["sendDiagnosticsStatusNotification"]
    >
  ): ReturnType<
    IChargePointMessageHandler["sendDiagnosticsStatusNotification"]
  > {
    this.record("sendDiagnosticsStatusNotification", args);
  }

  sendFirmwareStatusNotification(
    ...args: Parameters<
      IChargePointMessageHandler["sendFirmwareStatusNotification"]
    >
  ): ReturnType<IChargePointMessageHandler["sendFirmwareStatusNotification"]> {
    this.record("sendFirmwareStatusNotification", args);
  }

  sendLogStatusNotification(
    ...args: Parameters<IChargePointMessageHandler["sendLogStatusNotification"]>
  ): ReturnType<IChargePointMessageHandler["sendLogStatusNotification"]> {
    this.record("sendLogStatusNotification", args);
  }

  sendSignedFirmwareStatusNotification(
    ...args: Parameters<
      IChargePointMessageHandler["sendSignedFirmwareStatusNotification"]
    >
  ): ReturnType<
    IChargePointMessageHandler["sendSignedFirmwareStatusNotification"]
  > {
    this.record("sendSignedFirmwareStatusNotification", args);
  }

  sendNotifyEvent(
    ...args: Parameters<IChargePointMessageHandler["sendNotifyEvent"]>
  ): ReturnType<IChargePointMessageHandler["sendNotifyEvent"]> {
    this.record("sendNotifyEvent", args);
  }

  queueNotifyEvent(
    ...args: Parameters<IChargePointMessageHandler["queueNotifyEvent"]>
  ): ReturnType<IChargePointMessageHandler["queueNotifyEvent"]> {
    this.record("queueNotifyEvent", args);
  }

  highestQueuedNotifyEventId(
    ...args: Parameters<
      IChargePointMessageHandler["highestQueuedNotifyEventId"]
    >
  ): ReturnType<IChargePointMessageHandler["highestQueuedNotifyEventId"]> {
    this.record("highestQueuedNotifyEventId", args);
    return 12;
  }

  setBootStatus(
    ...args: Parameters<IChargePointMessageHandler["setBootStatus"]>
  ): ReturnType<IChargePointMessageHandler["setBootStatus"]> {
    this.record("setBootStatus", args);
  }

  getDataTransferHandler(): ReturnType<
    IChargePointMessageHandler["getDataTransferHandler"]
  > {
    this.record("getDataTransferHandler", []);
    return this.dataTransferHandler;
  }

  onWebSocketClosed(): ReturnType<
    IChargePointMessageHandler["onWebSocketClosed"]
  > {
    this.record("onWebSocketClosed", []);
  }

  flushPendingQueue(): ReturnType<
    IChargePointMessageHandler["flushPendingQueue"]
  > {
    this.record("flushPendingQueue", []);
  }
}

function expectCall(
  handler: FakeMessageHandler,
  method: HandlerMethod,
  args: unknown[],
): void {
  expect(handler.calls).toEqual([{ method, args }]);
  handler.calls.length = 0;
}

describe("Outbox", () => {
  it("delegates every outbound handler method with the same arguments", () => {
    const handler = new FakeMessageHandler();
    const outbox = new Outbox(handler);
    const bootPayload: BootNotification = {
      chargePointVendor: "Vendor",
      chargePointModel: "Model",
    };
    const statusOpts: Parameters<
      IChargePointMessageHandler["sendStatusNotification"]
    >[2] = {
      errorCode: "NoError",
      info: "available",
      vendorErrorCode: "VENDOR-1",
      vendorId: "Vendor",
      timestamp: new Date("2026-01-02T03:04:05.000Z"),
    };
    const transaction: Transaction = {
      id: 42,
      connectorId: 1,
      tagId: "TAG-1",
      meterStart: 100,
      meterStop: 200,
      startTime: new Date("2026-01-02T03:04:05.000Z"),
      stopTime: new Date("2026-01-02T04:04:05.000Z"),
      meterSent: false,
    };
    const bootStatus: Parameters<
      IChargePointMessageHandler["setBootStatus"]
    >[0] = {
      status: "Rejected",
      retryAfter: new Date("2026-01-02T05:04:05.000Z"),
    };

    outbox.sendBootNotification(bootPayload);
    expectCall(handler, "sendBootNotification", [bootPayload, undefined]);
    outbox.sendBootNotification(bootPayload, "RemoteReset");
    expectCall(handler, "sendBootNotification", [bootPayload, "RemoteReset"]);

    outbox.sendHeartbeat();
    expectCall(handler, "sendHeartbeat", []);

    outbox.sendStatusNotification(1, OCPPStatus.Available, statusOpts);
    expectCall(handler, "sendStatusNotification", [
      1,
      OCPPStatus.Available,
      statusOpts,
    ]);

    outbox.authorize("TAG-1");
    expectCall(handler, "authorize", ["TAG-1"]);

    const event: TransactionLifecycleEvent = {
      phase: "ended",
      transaction,
      connectorId: 1,
    };
    outbox.sendTransactionEvent(event);
    expectCall(handler, "sendTransactionEvent", [event]);

    outbox.sendChargingState(1, OCPPStatus.Charging);
    expectCall(handler, "sendChargingState", [1, OCPPStatus.Charging]);

    const updateOptions: Parameters<
      IChargePointMessageHandler["sendTransactionUpdate"]
    >[1] = { triggerReason: "MeterValuePeriodic", meterValues: true };
    outbox.sendTransactionUpdate(1, updateOptions);
    expectCall(handler, "sendTransactionUpdate", [1, updateOptions]);

    const overrides = {
      measurands: ["Energy.Active.Import.Register"],
      timestamp: new Date("2026-10-28T12:15:00Z"),
    };
    outbox.sendMeterValue(42, 1, "Sample.Clock", overrides);
    expectCall(handler, "sendMeterValue", [42, 1, "Sample.Clock", overrides]);

    void outbox.sendDataTransfer("Vendor", "Message", '{"ok":true}');
    expectCall(handler, "sendDataTransfer", [
      "Vendor",
      "Message",
      '{"ok":true}',
    ]);

    const expert = { action: "Heartbeat", payload: {}, skipValidation: true };
    void outbox.sendOcppCall(expert);
    expectCall(handler, "sendOcppCall", [expert]);

    void outbox.sendSecurityEventNotification(
      "StartupOfTheDevice",
      "boot accepted",
    );
    expectCall(handler, "sendSecurityEventNotification", [
      "StartupOfTheDevice",
      "boot accepted",
    ]);

    void outbox.sendSignCertificate();
    expectCall(handler, "sendSignCertificate", []);

    outbox.sendDiagnosticsStatusNotification("Uploading");
    expectCall(handler, "sendDiagnosticsStatusNotification", ["Uploading"]);

    // #345: the requestId rides through to the handler too.
    outbox.sendFirmwareStatusNotification("Downloaded", 41);
    expectCall(handler, "sendFirmwareStatusNotification", ["Downloaded", 41]);

    outbox.sendLogStatusNotification("Uploading", 7);
    expectCall(handler, "sendLogStatusNotification", ["Uploading", 7]);

    outbox.sendNotifyEvent([]);
    expectCall(handler, "sendNotifyEvent", [[]]);

    outbox.queueNotifyEvent([]);
    expectCall(handler, "queueNotifyEvent", [[]]);

    expect(outbox.highestQueuedNotifyEventId()).toBe(12);
    expectCall(handler, "highestQueuedNotifyEventId", []);

    outbox.sendSignedFirmwareStatusNotification("Downloading", 9);
    expectCall(handler, "sendSignedFirmwareStatusNotification", [
      "Downloading",
      9,
    ]);

    outbox.setBootStatus(bootStatus);
    expectCall(handler, "setBootStatus", [bootStatus]);

    expect(outbox.getDataTransferHandler()).toBe(handler.dataTransferHandler);
    expectCall(handler, "getDataTransferHandler", []);

    outbox.onWebSocketClosed();
    expectCall(handler, "onWebSocketClosed", []);

    outbox.flushPendingQueue();
    expectCall(handler, "flushPendingQueue", []);
  });
});
