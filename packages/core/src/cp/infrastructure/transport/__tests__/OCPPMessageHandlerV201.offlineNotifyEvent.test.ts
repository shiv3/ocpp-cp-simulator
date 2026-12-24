import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  MAX_QUEUED_NOTIFY_EVENTS,
  OCPPMessageHandlerV201,
} from "../OCPPMessageHandlerV201";
import type { OCPPWebSocket } from "../OCPPWebSocket";
import type { Logger } from "../../../shared/Logger";
import type { ChargePoint } from "../../../domain/charge-point/ChargePoint";
import type { Transaction } from "../../../domain/connector/Transaction";
import type { MonitoringEvent } from "../../../domain/monitoring/MonitorEvaluation";
import { strictValidationErrors } from "@ocpp-cp-simulator/ocpp/validate";
import { v201Schemas } from "@ocpp-cp-simulator/ocpp/v201/schemas";
import { v21Schemas } from "@ocpp-cp-simulator/ocpp/v21/schemas";
import { StationTopology } from "../../../domain/topology/StationTopology";

/**
 * #538, OCPP 2.0.1 / 2.1 N07.FR.04 / N08.FR.03 on the E11 queue (#528):
 * a queued NotifyEvent report is replayed after Boot Accepted, in the
 * order it was produced among the queued TransactionEvents, in parts cut
 * at send time, without any offline marker (NotifyEventRequest has none).
 * A queued NotifyEvent never holds a live TransactionEvent back.
 */

type Settle = (s: { outcome: string }) => void;

class FakeSocket {
  calls: Array<{ action: string; payload: unknown }> = [];
  connected = true;
  /** CALLs `sendAction` refuses next (network-sim refusal, not_accepted). */
  refuseNext = 0;
  /** The next CALL of this action `sendAction` refuses, once. */
  refuseAction: string | null = null;
  /** The CSMS answers each written CALL after the write returns. A 2.x
   *  station sends the next CALL only after the answer (#708). */
  autoAnswer = false;
  private handler:
    | ((type: number, id: string, action: string, payload: unknown) => void)
    | null = null;
  setMessageHandler(
    handler: (
      type: number,
      id: string,
      action: string,
      payload: unknown,
    ) => void,
  ): void {
    this.handler = handler;
  }
  onCloseTransaction(): void {}
  isConnected(): boolean {
    return this.connected;
  }
  currentGeneration(): { gen: number; closeCause: string | null } {
    return { gen: 1, closeCause: null };
  }
  sendAction(
    messageId: string,
    action: string,
    payload: unknown,
    _gen: unknown,
    onSettled?: Settle,
  ): boolean {
    if (this.refuseNext > 0) {
      this.refuseNext -= 1;
      return false;
    }
    if (this.refuseAction === action) {
      this.refuseAction = null;
      return false;
    }
    this.calls.push({ action, payload });
    onSettled?.({ outcome: "written" });
    if (this.autoAnswer) {
      queueMicrotask(() => this.handler?.(3, messageId, action, {}));
    }
    return true;
  }
  actions(): string[] {
    return this.calls.map((c) => c.action);
  }
  notifyEvents(): Record<string, unknown>[] {
    return this.calls
      .filter((c) => c.action === "NotifyEvent")
      .map((c) => c.payload as Record<string, unknown>);
  }
}

const logger = {
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  debug: vi.fn(),
} as unknown as Logger;

const NOTIFY_EVENT_SCHEMAS: Record<string, object> = {
  "OCPP-2.0.1": v201Schemas.notifyEventRequestV201,
  "OCPP-2.1": v21Schemas.notifyEventRequestV21,
};

function event(
  eventId: number,
  severity = 4,
  actualValue = "500",
): MonitoringEvent {
  return {
    eventId,
    timestamp: new Date("2026-10-30T12:00:00.000Z"),
    monitor: {
      id: 1,
      type: "UpperThreshold",
      severity,
      value: 400,
      transaction: false,
      component: { name: "OCPPCommCtrlr" },
      variable: { name: "HeartbeatInterval" },
      valueKey: "HeartbeatInterval",
      origin: "CustomMonitor",
    },
    trigger: "Alerting",
    cleared: false,
    actualValue,
  };
}

function setup(ocppVersion: string, offlineQueuingSeverity = 5) {
  const socket = new FakeSocket();
  const tx = {
    cpTransactionId: "tx-538",
    cpNextSeqNo: 0,
    tagId: "TAG-538",
    startTime: new Date("2026-10-30T10:00:00.000Z"),
    stopTime: null,
    meterStart: 0,
    meterStop: null,
  } as unknown as Transaction;
  const connector = { id: 1, transaction: tx, markTransactionChanged() {} };
  const cp = {
    id: `CP-538-${ocppVersion}`,
    ocppVersion,
    topology: StationTopology.identity(1),
    connectors: new Map([[1, connector]]),
    getConnector: () => connector,
    notifyOutgoingCall: vi.fn(),
    signedMeterFor: () => null,
    configuration: {
      transactionMessageAttempts: () => 3,
      transactionMessageRetryInterval: () => 60,
      messageTimeout: () => 30,
      meterValuesSampledData: () => [],
      stopTxnSampledData: () => [],
      stopTxnAlignedData: () => [],
      txStartedMeasurands: () => [],
      offlineQueuingSeverity: () => offlineQueuingSeverity,
      offlineQueueMaxEvents: () => 1000,
    },
  };
  const handler = new OCPPMessageHandlerV201(
    cp as unknown as ChargePoint,
    socket as unknown as OCPPWebSocket,
    logger,
  );
  const start = () =>
    handler.publish({
      kind: "transaction",
      lifecycle: {
        phase: "started",
        transaction: tx,
        connectorId: 1,
      },
    });
  const update = () =>
    handler.publish({
      kind: "transactionUpdate",
      connectorId: 1,
      options: { triggerReason: "MeterValuePeriodic" },
    });
  const close = () => {
    socket.connected = false;
    handler.onWebSocketClosed();
  };
  const reconnect = async () => {
    socket.connected = true;
    // The replay goes one CALL at a time (#708): the CSMS answers each.
    socket.autoAnswer = true;
    handler.flushPendingQueue();
    // Until the chain of answered CALLs stops growing.
    for (let seen = -1; seen !== socket.calls.length;) {
      seen = socket.calls.length;
      for (let i = 0; i < 50; i++) await Promise.resolve();
    }
  };
  return { socket, handler, start, update, close, reconnect };
}

describe.each(["OCPP-2.0.1", "OCPP-2.1"])(
  "%s offline NotifyEvent queue (#538, N07.FR.04)",
  (version) => {
    beforeEach(() => {
      vi.useFakeTimers();
      vi.mocked(logger.warn).mockClear();
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    const expectValid = (payloads: Record<string, unknown>[]) => {
      expect(payloads.length).toBeGreaterThan(0);
      for (const payload of payloads) {
        expect(
          strictValidationErrors(NOTIFY_EVENT_SCHEMAS[version], payload),
        ).toEqual([]);
        expect(payload).not.toHaveProperty("offline");
      }
    };

    it("replays a queued report after Boot Accepted, schema-valid and without an offline marker", async () => {
      const { socket, handler, close, reconnect } = setup(version);
      close();
      handler.publish({
        kind: "notifyEventQueued",
        events: [event(1), event(2, 3, "600")],
      });
      expect(socket.calls).toEqual([]);

      await reconnect();

      const replayed = socket.notifyEvents();
      expectValid(replayed);
      expect(replayed).toEqual([
        expect.objectContaining({
          generatedAt: "2026-10-30T12:00:00.000Z",
          seqNo: 0,
          tbc: false,
        }),
      ]);
      const data = replayed[0].eventData as Record<string, unknown>[];
      expect(data.map((d) => [d.eventId, d.actualValue])).toEqual([
        [1, "500"],
        [2, "600"],
      ]);
      expect(data[0].severity).toBe(version === "OCPP-2.1" ? 4 : undefined);
    });

    it("replays NotifyEvents and TransactionEvents in the order they were produced", async () => {
      const { socket, handler, start, update, close, reconnect } =
        setup(version);
      close();
      start();
      handler.publish({ kind: "notifyEventQueued", events: [event(1)] });
      update();
      await reconnect();
      expect(socket.actions()).toEqual([
        "TransactionEvent",
        "NotifyEvent",
        "TransactionEvent",
      ]);
    });

    it("cuts a large report into parts at send time (N07.FR.07)", async () => {
      const { socket, handler, close, reconnect } = setup(version);
      close();
      handler.publish({
        kind: "notifyEventQueued",
        events: Array.from({ length: 150 }, (_, i) => event(i + 1)),
      });
      await reconnect();
      const parts = socket.notifyEvents();
      expectValid(parts);
      expect(
        parts.map((p) => [p.seqNo, p.tbc, (p.eventData as unknown[]).length]),
      ).toEqual([
        [0, true, 100],
        [1, false, 50],
      ]);
    });

    it("does not hold a live TransactionEvent behind a queued NotifyEvent", async () => {
      const { socket, handler, start, close, reconnect } = setup(version);
      close();
      handler.publish({ kind: "notifyEventQueued", events: [event(1)] });
      // The replay is refused: the NotifyEvent stays at the head.
      socket.refuseNext = 1;
      await reconnect();
      expect(socket.calls).toEqual([]);

      start();
      expect(socket.actions()).toEqual(["TransactionEvent"]);
      expect(
        (socket.calls[0].payload as { offline?: boolean }).offline,
      ).toBeUndefined();

      // The next Boot Accepted replays the NotifyEvent kept at the head.
      await reconnect();
      expect(socket.actions()).toEqual(["TransactionEvent", "NotifyEvent"]);
    });

    it("lets a live TransactionEvent through once the queued ones replayed, a refused NotifyEvent left at the head", async () => {
      const { socket, handler, start, update, close, reconnect } =
        setup(version);
      close();
      start();
      handler.publish({ kind: "notifyEventQueued", events: [event(1)] });
      socket.refuseAction = "NotifyEvent";
      await reconnect();
      expect(socket.actions()).toEqual(["TransactionEvent"]);

      update();
      expect(socket.actions()).toEqual([
        "TransactionEvent",
        "TransactionEvent",
      ]);
      expect(
        (socket.calls[1].payload as { offline?: boolean }).offline,
      ).toBeUndefined();
    });

    it("keeps the TransactionEvents queued behind a refused NotifyEvent in order", async () => {
      const { socket, handler, start, update, close, reconnect } =
        setup(version);
      close();
      handler.publish({ kind: "notifyEventQueued", events: [event(1)] });
      start();
      socket.refuseAction = "NotifyEvent";
      await reconnect();
      expect(socket.calls).toEqual([]);

      // FIFO, as behind a refused TransactionEvent: a new event joins them.
      update();
      expect(socket.calls).toEqual([]);
      await reconnect();
      expect(socket.actions()).toEqual([
        "NotifyEvent",
        "TransactionEvent",
        "TransactionEvent",
      ]);
    });

    it("caps the queued NotifyEvent reports, dropping the oldest, never a TransactionEvent", async () => {
      const { socket, handler, start, update, close, reconnect } =
        setup(version);
      const overflow = 5;
      const fullWarnings = () =>
        vi
          .mocked(logger.warn)
          .mock.calls.filter(([message]) =>
            String(message).includes("Offline NotifyEvent queue full"),
          );
      close();
      start();
      for (let i = 1; i <= MAX_QUEUED_NOTIFY_EVENTS + overflow; i += 1) {
        handler.publish({ kind: "notifyEventQueued", events: [event(i)] });
      }
      update();
      expect(fullWarnings()).toHaveLength(1);

      await reconnect();

      const actions = socket.actions();
      expect(actions.filter((a) => a === "TransactionEvent")).toHaveLength(2);
      expect(actions[0]).toBe("TransactionEvent");
      expect(actions.at(-1)).toBe("TransactionEvent");
      const replayed = socket
        .notifyEvents()
        .map((p) => (p.eventData as { eventId: number }[])[0].eventId);
      expect(replayed).toHaveLength(MAX_QUEUED_NOTIFY_EVENTS);
      expect(replayed[0]).toBe(overflow + 1);
      expect(replayed.at(-1)).toBe(MAX_QUEUED_NOTIFY_EVENTS + overflow);
      expect(
        vi
          .mocked(logger.warn)
          .mock.calls.some(([message]) =>
            String(message).includes(
              `Dropped ${overflow} queued NotifyEvent report(s)`,
            ),
          ),
      ).toBe(true);

      // A new outage warns again.
      close();
      for (let i = 0; i <= MAX_QUEUED_NOTIFY_EVENTS; i += 1) {
        handler.publish({ kind: "notifyEventQueued", events: [event(i)] });
      }
      expect(fullWarnings()).toHaveLength(2);
    });

    it("drops a Periodic-only report before a threshold crossing at the cap", async () => {
      const { socket, handler, close, reconnect } = setup(version);
      const periodic = (eventId: number): MonitoringEvent => ({
        ...event(eventId),
        trigger: "Periodic",
      });
      close();
      handler.publish({ kind: "notifyEventQueued", events: [event(1)] });
      handler.publish({
        kind: "notifyEventQueued",
        events: [periodic(2), event(3)],
      });
      for (let i = 4; i <= MAX_QUEUED_NOTIFY_EVENTS + 3; i += 1) {
        handler.publish({ kind: "notifyEventQueued", events: [periodic(i)] });
      }
      await reconnect();
      const replayed = socket
        .notifyEvents()
        .map((p) => (p.eventData as { eventId: number }[])[0].eventId);
      expect(replayed).toHaveLength(MAX_QUEUED_NOTIFY_EVENTS);
      // The oldest Periodic-only reports (4, 5) went; the Alerting report 1
      // and the mixed report 2 stayed.
      expect(replayed.slice(0, 3)).toEqual([1, 2, 6]);
    });

    it("logs a queued report at debug, not one warn per report", () => {
      const { handler, close } = setup(version);
      close();
      vi.mocked(logger.warn).mockClear();
      handler.publish({ kind: "notifyEventQueued", events: [event(1)] });
      handler.publish({ kind: "notifyEventQueued", events: [event(2)] });
      expect(logger.warn).not.toHaveBeenCalled();
      expect(
        vi
          .mocked(logger.debug)
          .mock.calls.filter(([message]) =>
            String(message).includes("queued while offline"),
          ),
      ).toHaveLength(2);
    });

    it("reports the highest eventId queued, 0 when none", () => {
      const { handler, close } = setup(version);
      expect(handler.highestQueuedNotifyEventId()).toBe(0);
      close();
      handler.publish({
        kind: "notifyEventQueued",
        events: [event(4), event(9)],
      });
      handler.publish({ kind: "notifyEventQueued", events: [event(2)] });
      expect(handler.highestQueuedNotifyEventId()).toBe(9);
    });

    it("queues a NotifyEvent the socket is down for, per OfflineQueuingSeverity", async () => {
      const { socket, handler, close, reconnect } = setup(version, 4);
      close();
      handler.publish({
        kind: "notifyEvent",
        events: [event(1, 4), event(2, 5)],
      });
      await reconnect();
      const replayed = socket.notifyEvents();
      expectValid(replayed);
      expect(
        (replayed[0].eventData as { eventId: number }[]).map((d) => d.eventId),
      ).toEqual([1]);
    });
  },
);
