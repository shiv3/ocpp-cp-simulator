import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { OCPPMessageHandler } from "../OCPPMessageHandler";
import { OCPPMessageType, OCPPStatus } from "../../../domain/types/OcppTypes";
import { Logger, LogLevel } from "../../../shared/Logger";
import type { ProtocolCodec } from "../profile/ProtocolProfile";
import type { OCPPWebSocket } from "../OCPPWebSocket";
import type { ChargePoint } from "../../../domain/charge-point/ChargePoint";
import type { ChargePointEvents } from "../../../domain/charge-point/ChargePointEvents";
import type { Transaction } from "../../../domain/connector/Transaction";
import type { GenerationToken, Settlement } from "../network-sim";

/**
 * #527, OCPP 1.6 Part 2 §3.7.1: a CALLERROR answering a transaction-related
 * message is a failure to process it. The station sends the message again,
 * waiting `TransactionMessageRetryInterval` seconds times the number of
 * preceding transmissions, until `TransactionMessageAttempts` transmissions
 * failed, then discards it. The transaction keeps running. Driven by fake
 * timers; the end-to-end cases against a mock CSMS are in
 * v16TransactionMessageCallError.bun.test.ts.
 */
class FakeSocket {
  readonly written: Array<{ id: string; action: string; payload: unknown }> =
    [];
  incoming: ((...args: unknown[]) => void) | null = null;
  connected = true;
  private readonly gen: GenerationToken = { gen: 0, closeCause: null };

  setMessageHandler(handler: (...args: unknown[]) => void): void {
    this.incoming = handler;
  }
  currentGeneration(): GenerationToken {
    return this.gen;
  }
  isConnected(): boolean {
    return this.connected;
  }
  sendAction(
    id: string,
    action: string,
    payload: unknown,
    _gen: GenerationToken,
    onSettled?: (s: Settlement) => void,
  ): boolean {
    if (!this.connected) return false;
    this.written.push({ id, action, payload });
    onSettled?.({ outcome: "written" });
    return true;
  }
  last() {
    return this.written[this.written.length - 1]!;
  }
  callError(id: string, errorCode = "InternalError"): void {
    this.incoming?.(OCPPMessageType.CALLERROR, id, undefined, {
      errorCode,
      errorDescription: "boom",
      errorDetails: {},
    });
  }
  callResult(id: string, payload: unknown): void {
    this.incoming?.(OCPPMessageType.CALLRESULT, id, undefined, payload);
  }
  of(action: string) {
    return this.written.filter((w) => w.action === action);
  }
}

function transaction(overrides: Partial<Transaction> = {}): Transaction {
  return {
    id: 0,
    connectorId: 1,
    tagId: "TAG-527",
    meterStart: 0,
    meterStop: null,
    startTime: new Date("2026-10-30T10:00:00.000Z"),
    stopTime: null,
    meterSent: false,
    ...overrides,
  } as Transaction;
}

function setup(config: { attempts?: number; interval?: number } = {}) {
  const socket = new FakeSocket();
  const connector = {
    id: 1,
    status: OCPPStatus.Preparing,
    transaction: transaction() as Transaction | null,
    transactionId: undefined as number | undefined,
    assignTransactionId(id: number) {
      this.transactionId = id;
    },
    markStartCallError() {
      if (this.transaction) this.transaction.startCallError = true;
    },
  };
  const connector2 = {
    ...connector,
    id: 2,
    transaction: transaction({ connectorId: 2 }) as Transaction | null,
    assignTransactionId(id: number) {
      this.transactionId = id;
    },
    markStartCallError() {
      if (this.transaction) this.transaction.startCallError = true;
    },
  };
  const rejected: Array<ChargePointEvents["transactionMessageRejected"]> = [];
  const discarded: Array<ChargePointEvents["transactionMessageDiscarded"]> = [];
  const chargePoint = {
    id: "CP-527",
    connectors: new Map([
      [1, connector],
      [2, connector2],
    ]),
    getConnector: vi.fn((id?: number) => (id === 2 ? connector2 : connector)),
    notifyOutgoingCall: vi.fn(),
    recordAuthorizationResult: vi.fn(),
    signedMeterFor: vi.fn(() => null),
    updateConnectorStatus: vi.fn((_id: number, status: OCPPStatus) => {
      connector.status = status;
    }),
    cleanTransaction: vi.fn(),
    notifyTransactionMessageRejected: vi.fn(
      (e: ChargePointEvents["transactionMessageRejected"]) => rejected.push(e),
    ),
    notifyTransactionMessageDiscarded: vi.fn(
      (e: ChargePointEvents["transactionMessageDiscarded"]) =>
        discarded.push(e),
    ),
    configuration: {
      transactionMessageAttempts: vi.fn(() => config.attempts ?? 3),
      transactionMessageRetryInterval: vi.fn(() => config.interval ?? 60),
      stopTxnSampledData: vi.fn(() => []),
      stopTxnAlignedData: vi.fn(() => []),
    },
  };
  const codec: ProtocolCodec = { outgoingWarning: () => null };
  const handler = new OCPPMessageHandler(
    chargePoint as unknown as ChargePoint,
    socket as unknown as OCPPWebSocket,
    new Logger(LogLevel.ERROR),
    codec,
  );
  handler.setBootStatus({ status: "Accepted" });
  return {
    socket,
    connector,
    connector2,
    chargePoint,
    handler,
    rejected,
    discarded,
  };
}

describe("OCPP 1.6 transaction message CALLERROR retry (#527, §3.7.1)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("resends StartTransaction after interval x1, then x2, then discards it", async () => {
    const { socket, connector, chargePoint, handler, rejected, discarded } =
      setup();
    handler.sendTransactionEvent({
      phase: "started",
      transaction: connector.transaction!,
      connectorId: 1,
    });
    const first = socket.last();
    expect(first.action).toBe("StartTransaction");

    socket.callError(first.id);
    expect(rejected).toEqual([
      {
        connectorId: 1,
        transactionId: "0",
        action: "StartTransaction",
        reason: "callError",
        errorCode: "InternalError",
        attempt: 1,
      },
    ]);
    await vi.advanceTimersByTimeAsync(59_999);
    expect(socket.of("StartTransaction")).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    const second = socket.last();
    expect(second.action).toBe("StartTransaction");
    expect(second.id).not.toBe(first.id);
    expect(second.payload).toEqual(first.payload);

    socket.callError(second.id);
    await vi.advanceTimersByTimeAsync(119_999);
    expect(socket.of("StartTransaction")).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    const third = socket.last();
    expect(third.action).toBe("StartTransaction");

    socket.callError(third.id, "FormationViolation");
    expect(rejected.map((r) => r.attempt)).toEqual([1, 2, 3]);
    expect(discarded).toEqual([
      {
        connectorId: 1,
        transactionId: "0",
        action: "StartTransaction",
        reason: "callError",
        errorCode: "FormationViolation",
        attempts: 3,
      },
    ]);
    await vi.advanceTimersByTimeAsync(600_000);
    expect(socket.of("StartTransaction")).toHaveLength(3);
    // The transaction keeps running, with its placeholder id: it was never
    // closed, and the station proceeds to Charging.
    expect(chargePoint.cleanTransaction).not.toHaveBeenCalled();
    expect(connector.transaction?.stopTime).toBeNull();
    expect(connector.transaction?.id).toBe(0);
    expect(chargePoint.updateConnectorStatus).toHaveBeenCalledTimes(1);
    expect(connector.status).toBe(OCPPStatus.Charging);
  });

  it("leaves the connector status alone while retrying, and after a discard out of Preparing", async () => {
    const { socket, connector, chargePoint, handler } = setup({
      attempts: 2,
      interval: 1,
    });
    handler.sendTransactionEvent({
      phase: "started",
      transaction: connector.transaction!,
      connectorId: 1,
    });
    socket.callError(socket.last().id);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(chargePoint.updateConnectorStatus).not.toHaveBeenCalled();

    // A scenario's statusChange moved it on meanwhile: the discard does not
    // undo it.
    connector.status = OCPPStatus.SuspendedEV;
    socket.callError(socket.last().id);
    expect(chargePoint.updateConnectorStatus).not.toHaveBeenCalled();
    expect(connector.status).toBe(OCPPStatus.SuspendedEV);
  });

  it("resends StopTransaction with its transaction id and reports it", async () => {
    const { socket, handler, rejected, discarded } = setup({
      attempts: 2,
      interval: 10,
    });
    handler.sendTransactionEvent({
      phase: "ended",
      transaction: transaction({
        id: 42,
        meterStop: 1_000,
        stopTime: new Date("2026-10-30T11:00:00.000Z"),
      }),
      connectorId: 1,
    });
    const first = socket.last();
    socket.callError(first.id);
    await vi.advanceTimersByTimeAsync(10_000);
    const second = socket.last();
    expect(second.action).toBe("StopTransaction");
    expect(second.payload).toEqual(first.payload);
    socket.callError(second.id);

    expect(rejected).toMatchObject([
      { action: "StopTransaction", transactionId: "42", attempt: 1 },
      { action: "StopTransaction", transactionId: "42", attempt: 2 },
    ]);
    expect(discarded).toMatchObject([
      { action: "StopTransaction", transactionId: "42", attempts: 2 },
    ]);
  });

  it("TransactionMessageAttempts 0 or 1: the first CALLERROR discards", () => {
    for (const attempts of [0, 1]) {
      const { socket, connector, handler, discarded } = setup({ attempts });
      handler.sendTransactionEvent({
        phase: "started",
        transaction: connector.transaction!,
        connectorId: 1,
      });
      socket.callError(socket.last().id);
      expect(discarded).toMatchObject([{ attempts: 1 }]);
      vi.runAllTimers();
      expect(socket.of("StartTransaction")).toHaveLength(1);
    }
  });

  it("a negative TransactionMessageRetryInterval resends at once", async () => {
    const { socket, connector, handler } = setup({ interval: -5 });
    handler.sendTransactionEvent({
      phase: "started",
      transaction: connector.transaction!,
      connectorId: 1,
    });
    socket.callError(socket.last().id);
    await vi.advanceTimersByTimeAsync(0);
    expect(socket.of("StartTransaction")).toHaveLength(2);
  });

  it("never resends an expert call", async () => {
    const { socket, handler, rejected } = setup();
    const answer = handler.sendOcppCall({
      action: "StartTransaction",
      payload: {
        connectorId: 1,
        idTag: "TAG-527",
        meterStart: 0,
        timestamp: "2026-10-30T10:00:00.000Z",
      },
      applyResponse: true,
    });
    socket.callError(socket.last().id);
    expect((await answer).kind).toBe("callError");
    await vi.advanceTimersByTimeAsync(600_000);
    expect(socket.of("StartTransaction")).toHaveLength(1);
    expect(rejected).toEqual([]);
  });

  it("on close, a waiting resend goes to the offline queue and is replayed once after the boot, keeping its count", async () => {
    const { socket, connector, handler, rejected } = setup();
    handler.sendTransactionEvent({
      phase: "started",
      transaction: connector.transaction!,
      connectorId: 1,
    });
    const first = socket.last();
    socket.callError(first.id);

    socket.connected = false;
    handler.onWebSocketClosed();
    await vi.advanceTimersByTimeAsync(600_000);
    expect(socket.of("StartTransaction")).toHaveLength(1);

    socket.connected = true;
    handler.flushPendingQueue();
    const replayed = socket.last();
    expect(replayed.action).toBe("StartTransaction");
    expect(replayed.payload).toEqual(first.payload);
    // Short of the 30 s watchdog: the CALLERROR below must count.
    await vi.advanceTimersByTimeAsync(29_000);
    expect(socket.of("StartTransaction")).toHaveLength(2);

    // §3.7.1 counts failures for this message: the replay is transmission 2.
    socket.callError(replayed.id);
    expect(rejected.map((r) => r.attempt)).toEqual([1, 2]);
  });

  it("a written but unanswered transaction message queued at shutdown goes to the offline queue and is replayed after the boot", async () => {
    const { socket, connector, handler } = setup();
    handler.sendTransactionEvent({
      phase: "started",
      transaction: connector.transaction!,
      connectorId: 1,
    });
    const first = socket.last();
    // No answer when a graceful shutdown stops waiting (§3.7).
    expect(handler.queueUnansweredTransactionCall()).toBe(true);
    socket.connected = false;
    handler.onWebSocketClosed();
    await vi.advanceTimersByTimeAsync(600_000);
    expect(socket.of("StartTransaction")).toHaveLength(1);

    socket.connected = true;
    handler.flushPendingQueue();
    expect(socket.of("StartTransaction")).toHaveLength(2);
    expect(socket.last().payload).toEqual(first.payload);
  });

  it("a shutdown with a second transaction message queued behind the unanswered one replays both (#790)", async () => {
    const { socket, connector, handler } = setup();
    handler.sendTransactionEvent({
      phase: "started",
      transaction: connector.transaction!,
      connectorId: 1,
    });
    const first = socket.last();
    // Serialized behind the first (§4.1.1): not on the wire yet.
    handler.sendTransactionEvent({
      phase: "ended",
      transaction: {
        ...connector.transaction!,
        stopTime: new Date(),
        meterStop: 10,
      },
      connectorId: 1,
    });
    expect(socket.written).toHaveLength(1);

    expect(handler.queueUnansweredTransactionCall()).toBe(true);
    // The queued CALL must not be written while the socket is closing.
    expect(socket.written).toHaveLength(1);
    socket.connected = false;
    handler.onWebSocketClosed();

    socket.connected = true;
    handler.flushPendingQueue();
    await vi.advanceTimersByTimeAsync(0);
    expect(socket.last().payload).toEqual(first.payload);
    socket.callResult(socket.last().id, {
      transactionId: 1,
      idTagInfo: { status: "Accepted" },
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(socket.written).toHaveLength(3);
    expect(socket.written.map((w) => w.action)).toEqual([
      "StartTransaction",
      "StartTransaction",
      "StopTransaction",
    ]);
  });

  it("a link that keeps dropping does not extend the count: discarded after TransactionMessageAttempts transmissions", async () => {
    const { socket, connector, handler, rejected, discarded } = setup();
    handler.sendTransactionEvent({
      phase: "started",
      transaction: connector.transaction!,
      connectorId: 1,
    });
    for (let dropped = 0; dropped < 2; dropped++) {
      socket.callError(socket.last().id);
      socket.connected = false;
      handler.onWebSocketClosed();
      socket.connected = true;
      handler.flushPendingQueue();
    }
    socket.callError(socket.last().id);

    expect(rejected.map((r) => r.attempt)).toEqual([1, 2, 3]);
    expect(discarded).toMatchObject([{ attempts: 3 }]);
    socket.connected = false;
    handler.onWebSocketClosed();
    socket.connected = true;
    handler.flushPendingQueue();
    await vi.advanceTimersByTimeAsync(600_000);
    expect(socket.of("StartTransaction")).toHaveLength(3);
  });

  it("a replay answered CALLERROR waits as transmission 2 does, then is resent", async () => {
    const { socket, connector, handler } = setup();
    handler.sendTransactionEvent({
      phase: "started",
      transaction: connector.transaction!,
      connectorId: 1,
    });
    socket.callError(socket.last().id);
    socket.connected = false;
    handler.onWebSocketClosed();
    socket.connected = true;
    handler.flushPendingQueue();

    socket.callError(socket.last().id);

    await vi.advanceTimersByTimeAsync(119_999);
    expect(socket.of("StartTransaction")).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(socket.of("StartTransaction")).toHaveLength(3);
  });

  it("a message salvaged before its first transmission starts at 1", async () => {
    const { socket, connector, handler, rejected } = setup();
    socket.connected = false;
    handler.sendTransactionEvent({
      phase: "started",
      transaction: connector.transaction!,
      connectorId: 1,
    });
    socket.connected = true;
    handler.flushPendingQueue();

    socket.callError(socket.last().id);

    expect(rejected.map((r) => r.attempt)).toEqual([1]);
  });

  it("a StopTransaction.req resend keeps its count across a close too", async () => {
    const { socket, handler, rejected, discarded } = setup({ attempts: 2 });
    handler.sendTransactionEvent({
      phase: "ended",
      transaction: transaction({
        id: 42,
        meterStop: 1_000,
        stopTime: new Date("2026-10-30T11:00:00.000Z"),
      }),
      connectorId: 1,
    });
    socket.callError(socket.last().id);
    socket.connected = false;
    handler.onWebSocketClosed();
    socket.connected = true;
    handler.flushPendingQueue();

    socket.callError(socket.last().id);

    expect(rejected.map((r) => r.attempt)).toEqual([1, 2]);
    expect(discarded).toMatchObject([
      { action: "StopTransaction", attempts: 2 },
    ]);
  });

  describe("a StartTransaction resend and the transaction messages after it (#565, §3.7)", () => {
    const stopped = () =>
      transaction({
        meterStop: 1_000,
        stopTime: new Date("2026-10-30T11:00:00.000Z"),
      });

    function retrying() {
      const station = setup();
      station.handler.sendTransactionEvent({
        phase: "started",
        transaction: station.connector.transaction!,
        connectorId: 1,
      });
      station.socket.callError(station.socket.last().id);
      return station;
    }

    function stop(station: ReturnType<typeof setup>) {
      station.handler.sendTransactionEvent({
        phase: "ended",
        transaction: stopped(),
        connectorId: 1,
      });
    }

    const idOf = (w: { payload: unknown }) =>
      (w.payload as { transactionId: number }).transactionId;

    it("holds the StopTransaction.req until the resend is answered, then sends it with the conf's id", async () => {
      const station = retrying();
      stop(station);
      const { socket } = station;

      expect(socket.of("StopTransaction")).toHaveLength(0);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(socket.of("StartTransaction")).toHaveLength(2);
      // On the wire, unanswered: the stop still waits.
      expect(socket.of("StopTransaction")).toHaveLength(0);
      socket.callResult(socket.last().id, {
        transactionId: 565,
        idTagInfo: { status: "Accepted" },
      });

      expect(socket.of("StopTransaction")).toHaveLength(1);
      expect(idOf(socket.of("StopTransaction")[0]!)).toBe(565);
      expect(station.discarded).toEqual([]);
    });

    it("sends the held StopTransaction.req with -1 once the last attempt failed (errata 3.18)", async () => {
      const station = retrying();
      stop(station);
      const { socket } = station;

      await vi.advanceTimersByTimeAsync(60_000);
      socket.callError(socket.last().id);
      await vi.advanceTimersByTimeAsync(120_000);
      expect(socket.of("StopTransaction")).toHaveLength(0);
      socket.callError(socket.last().id);

      expect(socket.of("StartTransaction")).toHaveLength(3);
      expect(socket.of("StopTransaction")).toHaveLength(1);
      expect(idOf(socket.of("StopTransaction")[0]!)).toBe(-1);
      expect(station.discarded).toMatchObject([
        { action: "StartTransaction", attempts: 3 },
      ]);
    });

    it("a limit lowered while the resend waits discards it and releases the stop with -1", async () => {
      const station = retrying();
      stop(station);
      station.chargePoint.configuration.transactionMessageAttempts.mockReturnValue(
        1,
      );

      await vi.advanceTimersByTimeAsync(60_000);

      expect(station.socket.of("StartTransaction")).toHaveLength(1);
      expect(idOf(station.socket.of("StopTransaction")[0]!)).toBe(-1);
      expect(station.discarded).toMatchObject([
        { action: "StartTransaction", attempts: 1 },
      ]);
    });

    it("releases the stop when the resend times out: 1.6 does not retry a timeout", async () => {
      const station = retrying();
      stop(station);

      await vi.advanceTimersByTimeAsync(60_000 + 30_000);

      expect(station.socket.of("StopTransaction")).toHaveLength(1);
      expect(station.discarded).toEqual([]);
    });

    // #839: the timeout of the Start resend released its hold; a conf that
    // comes late must not release the hold of a newer resend.
    it("a late answer to a timed-out resend leaves a newer resend's hold alone", async () => {
      const station = retrying();
      const { socket, handler } = station;

      // The Start's resend (attempt 2) goes out after the interval and times
      // out: 1.6 does not retry a timeout, so its hold is released.
      await vi.advanceTimersByTimeAsync(60_000);
      expect(socket.of("StartTransaction")).toHaveLength(2);
      const lateStart = socket.last();
      await vi.advanceTimersByTimeAsync(30_000);

      // A newer chain: a Stop answered with CALLERROR holds what follows.
      stop(station);
      expect(socket.of("StopTransaction")).toHaveLength(1);
      socket.callError(socket.last().id);
      handler.sendTransactionEvent({
        phase: "started",
        transaction: transaction({ connectorId: 1, id: 0, tagId: "TAG-NEXT" }),
        connectorId: 1,
      });
      expect(socket.of("StartTransaction")).toHaveLength(2);

      socket.callResult(lateStart.id, {
        transactionId: 99,
        idTagInfo: { status: "Accepted" },
      });

      // The new Start still waits behind the Stop's resend.
      expect(socket.of("StartTransaction")).toHaveLength(2);
    });

    it("does not hold a CALL that is not transaction-related", async () => {
      const station = retrying();
      stop(station);

      station.handler.sendHeartbeat();

      expect(station.socket.of("Heartbeat")).toHaveLength(1);
      expect(station.socket.of("StopTransaction")).toHaveLength(0);
    });

    it("a StopTransaction.req queued behind the in-flight StartTransaction.req is held when that one fails", async () => {
      const station = setup();
      station.handler.sendTransactionEvent({
        phase: "started",
        transaction: station.connector.transaction!,
        connectorId: 1,
      });
      const first = station.socket.last();
      stop(station);
      expect(station.socket.of("StopTransaction")).toHaveLength(0);

      station.socket.callError(first.id);
      expect(station.socket.of("StopTransaction")).toHaveLength(0);
      await vi.advanceTimersByTimeAsync(60_000);
      station.socket.callResult(station.socket.last().id, {
        transactionId: 7,
        idTagInfo: { status: "Accepted" },
      });

      expect(station.socket.written.map((w) => w.action)).toEqual([
        "StartTransaction",
        "StartTransaction",
        "StopTransaction",
      ]);
      expect(idOf(station.socket.last())).toBe(7);
    });

    it("a stop after two CALLERRORs waits for both resends", async () => {
      const station = retrying();
      await vi.advanceTimersByTimeAsync(60_000);
      station.socket.callError(station.socket.last().id);
      stop(station);

      await vi.advanceTimersByTimeAsync(120_000);
      expect(station.socket.of("StopTransaction")).toHaveLength(0);
      station.socket.callResult(station.socket.last().id, {
        transactionId: 3,
        idTagInfo: { status: "Accepted" },
      });

      expect(station.socket.of("StartTransaction")).toHaveLength(3);
      expect(idOf(station.socket.of("StopTransaction")[0]!)).toBe(3);
    });

    it("moves the resend and the stop behind it to the offline queue when the socket closes, and replays them in order", async () => {
      const station = retrying();
      stop(station);
      const { socket, handler } = station;

      socket.connected = false;
      handler.onWebSocketClosed();
      socket.connected = true;
      handler.flushPendingQueue();

      expect(socket.written.map((w) => w.action)).toEqual([
        "StartTransaction",
        "StartTransaction",
      ]);
      socket.callResult(socket.last().id, {
        transactionId: 21,
        idTagInfo: { status: "Accepted" },
      });
      expect(socket.of("StopTransaction")).toHaveLength(1);
      expect(idOf(socket.of("StopTransaction")[0]!)).toBe(21);
      expect(station.discarded).toEqual([]);
    });

    it("does the same for a resend waiting in the serial queue", async () => {
      const station = retrying();
      const { socket, handler } = station;
      await vi.advanceTimersByTimeAsync(59_000);
      handler.sendHeartbeat();
      await vi.advanceTimersByTimeAsync(1_000);
      stop(station);

      socket.connected = false;
      handler.onWebSocketClosed();
      socket.connected = true;
      handler.flushPendingQueue();

      expect(socket.of("StartTransaction")).toHaveLength(2);
      socket.callResult(socket.last().id, {
        transactionId: 22,
        idTagInfo: { status: "Accepted" },
      });
      expect(idOf(socket.of("StopTransaction")[0]!)).toBe(22);
    });

    it("does the same when the resend falls due behind a closed boot gate", async () => {
      const station = retrying();
      const { socket, handler } = station;
      stop(station);
      handler.setBootStatus({ status: "Pending" });
      await vi.advanceTimersByTimeAsync(600_000);
      expect(socket.of("StartTransaction")).toHaveLength(1);

      handler.setBootStatus({ status: "Accepted" });
      handler.flushPendingQueue();

      expect(socket.of("StartTransaction")).toHaveLength(2);
      expect(socket.of("StopTransaction")).toHaveLength(0);
      socket.callResult(socket.last().id, {
        transactionId: 23,
        idTagInfo: { status: "Accepted" },
      });
      expect(idOf(socket.of("StopTransaction")[0]!)).toBe(23);
    });

    it("queues the held stop when the resend settles behind a closed boot gate", async () => {
      const station = retrying();
      const { socket, handler } = station;
      await vi.advanceTimersByTimeAsync(60_000);
      expect(socket.of("StartTransaction")).toHaveLength(2);
      stop(station);
      handler.setBootStatus({ status: "Pending" });

      socket.callResult(socket.last().id, {
        transactionId: 25,
        idTagInfo: { status: "Accepted" },
      });
      expect(socket.of("StopTransaction")).toHaveLength(0);

      handler.setBootStatus({ status: "Accepted" });
      handler.flushPendingQueue();
      expect(socket.of("StopTransaction")).toHaveLength(1);
      expect(idOf(socket.of("StopTransaction")[0]!)).toBe(25);
      expect(station.discarded).toEqual([]);
    });

    it("an offline stop follows the salvaged resend at the replay and takes its id", async () => {
      const { socket, connector, handler, discarded } = setup();
      handler.sendTransactionEvent({
        phase: "started",
        transaction: connector.transaction!,
        connectorId: 1,
      });
      socket.callError(socket.last().id);
      socket.connected = false;
      handler.onWebSocketClosed();
      handler.sendTransactionEvent({
        phase: "ended",
        transaction: stopped(),
        connectorId: 1,
      });

      socket.connected = true;
      handler.flushPendingQueue();
      expect(socket.of("StartTransaction")).toHaveLength(2);
      expect(socket.of("StopTransaction")).toHaveLength(0);
      socket.callResult(socket.last().id, {
        transactionId: 24,
        idTagInfo: { status: "Accepted" },
      });

      expect(idOf(socket.of("StopTransaction")[0]!)).toBe(24);
      expect(discarded).toEqual([]);
    });

    it("a replayed resend that fails again holds the replayed stop, queued behind it", async () => {
      const { socket, connector, handler, discarded } = setup();
      handler.sendTransactionEvent({
        phase: "started",
        transaction: connector.transaction!,
        connectorId: 1,
      });
      socket.callError(socket.last().id);
      socket.connected = false;
      handler.onWebSocketClosed();
      handler.sendTransactionEvent({
        phase: "ended",
        transaction: stopped(),
        connectorId: 1,
      });
      socket.connected = true;
      handler.flushPendingQueue();

      socket.callError(socket.last().id);
      expect(socket.of("StopTransaction")).toHaveLength(0);
      await vi.advanceTimersByTimeAsync(120_000);
      socket.callError(socket.last().id);

      expect(socket.of("StartTransaction")).toHaveLength(3);
      expect(idOf(socket.of("StopTransaction")[0]!)).toBe(-1);
      expect(discarded).toMatchObject([{ action: "StartTransaction" }]);
    });

    it("goes out while its transaction still runs", async () => {
      const { socket, discarded } = retrying();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(socket.of("StartTransaction")).toHaveLength(2);
      expect(discarded).toEqual([]);
    });

    it("carries on a StopTransaction.req and a MeterValues.req resend", async () => {
      const { socket, connector, handler, discarded } = setup();
      handler.sendTransactionEvent({
        phase: "ended",
        transaction: transaction({
          id: 42,
          meterStop: 1_000,
          stopTime: new Date("2026-10-30T11:00:00.000Z"),
        }),
        connectorId: 1,
      });
      socket.callError(socket.last().id);
      connector.transaction = null;

      await vi.advanceTimersByTimeAsync(60_000);

      expect(socket.of("StopTransaction")).toHaveLength(2);
      expect(discarded).toEqual([]);
    });
  });

  it("a CALLERROR after the CALL timed out changes nothing: 1.6 does not retry a timeout", async () => {
    const { socket, connector, handler, rejected, discarded } = setup();
    handler.sendTransactionEvent({
      phase: "started",
      transaction: connector.transaction!,
      connectorId: 1,
    });
    const first = socket.last();
    await vi.advanceTimersByTimeAsync(30_000);

    socket.callError(first.id);

    expect(rejected).toEqual([]);
    expect(discarded).toEqual([]);
    expect(connector.transaction?.startCallError).toBeUndefined();
    await vi.advanceTimersByTimeAsync(600_000);
    expect(socket.of("StartTransaction")).toHaveLength(1);
  });

  it("a resend's late CALLERROR ends its chain: the next attempt never goes out", async () => {
    const { socket, handler, rejected, discarded } = setup();
    handler.sendTransactionEvent({
      phase: "ended",
      transaction: transaction({
        id: 42,
        meterStop: 1_000,
        stopTime: new Date("2026-10-30T11:00:00.000Z"),
      }),
      connectorId: 1,
    });
    socket.callError(socket.last().id);
    await vi.advanceTimersByTimeAsync(60_000);
    const resend = socket.last();
    expect(socket.of("StopTransaction")).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(30_000);

    socket.callError(resend.id);

    expect(rejected.map((r) => r.attempt)).toEqual([1]);
    expect(discarded).toEqual([]);
    await vi.advanceTimersByTimeAsync(600_000);
    expect(socket.of("StopTransaction")).toHaveLength(2);
  });

  it("a CALLRESULT after the CALL timed out still applies to its transaction", async () => {
    const { socket, connector, handler } = setup();
    handler.sendTransactionEvent({
      phase: "started",
      transaction: connector.transaction!,
      connectorId: 1,
    });
    const first = socket.last();
    await vi.advanceTimersByTimeAsync(30_000);

    socket.callResult(first.id, {
      transactionId: 527,
      idTagInfo: { status: "Accepted" },
    });

    expect(connector.transactionId).toBe(527);
  });

  it("a CALLRESULT after the CALL timed out leaves a transaction started since alone", async () => {
    const { socket, connector, handler } = setup();
    handler.sendTransactionEvent({
      phase: "started",
      transaction: connector.transaction!,
      connectorId: 1,
    });
    const first = socket.last();
    await vi.advanceTimersByTimeAsync(30_000);
    connector.transaction = transaction({ tagId: "TAG-OTHER" });

    socket.callResult(first.id, {
      transactionId: 527,
      idTagInfo: { status: "Accepted" },
    });

    expect(connector.transactionId).toBeUndefined();
  });

  it("a resend due while the boot gate is closed waits in the offline queue", async () => {
    const { socket, connector, handler, rejected } = setup();
    handler.sendTransactionEvent({
      phase: "started",
      transaction: connector.transaction!,
      connectorId: 1,
    });
    const first = socket.last();
    socket.callError(first.id);
    // A TriggerMessage BootNotification answered Pending closes the gate
    // while the link stays up.
    handler.setBootStatus({ status: "Pending" });
    await vi.advanceTimersByTimeAsync(600_000);
    expect(socket.of("StartTransaction")).toHaveLength(1);

    handler.setBootStatus({ status: "Accepted" });
    handler.flushPendingQueue();
    const replayed = socket.last();
    expect(replayed.action).toBe("StartTransaction");
    expect(replayed.payload).toEqual(first.payload);
    socket.callError(replayed.id);
    expect(rejected.map((r) => r.attempt)).toEqual([1, 2]);
  });

  // #1050, §3.7: transaction-related messages are queued, not dropped, while
  // the boot is Pending or Rejected; replayed in order after Accepted.
  function meterValues(
    handler: unknown,
    transactionId: number | undefined,
    timestamp: string,
  ): void {
    (
      handler as {
        _delivery: {
          sendRequest(a: string, id: string, p: unknown): void;
        };
      }
    )._delivery.sendRequest("MeterValues", `mv-${timestamp}`, {
      ...(transactionId !== undefined && { transactionId }),
      connectorId: 1,
      meterValue: [
        {
          timestamp,
          sampledValue: [{ value: "1", measurand: "Power.Active.Import" }],
        },
      ],
    });
  }

  it("MeterValues of a transaction raised while the boot is Pending are queued and replayed in order before a newer sample", () => {
    const { socket, handler } = setup();
    const at = (s: number) =>
      new Date(Date.UTC(2030, 0, 1, 0, 0, s)).toISOString();
    handler.setBootStatus({ status: "Pending" });
    meterValues(handler, 5, at(1));
    meterValues(handler, 5, at(2));
    // No transaction: informational, still not sent (§4.7).
    meterValues(handler, undefined, at(3));
    meterValues(handler, 5, at(4));
    expect(socket.of("MeterValues")).toHaveLength(0);

    handler.setBootStatus({ status: "Accepted" });
    handler.flushPendingQueue();
    // A newer live sample, raised right after the gate opened.
    meterValues(handler, 5, at(5));
    const stamps: string[] = [];
    for (let i = 0; i < 5 && socket.of("MeterValues").length > i; i++) {
      const sent = socket.of("MeterValues")[i]!;
      stamps.push(
        (sent.payload as { meterValue: { timestamp: string }[] }).meterValue[0]!
          .timestamp,
      );
      socket.callResult(sent.id, {});
    }
    expect(stamps).toEqual([at(1), at(2), at(4), at(5)]);
  });

  it("a Rejected boot queues the MeterValues of a transaction too", () => {
    const { socket, handler } = setup();
    handler.setBootStatus({
      status: "Rejected",
      retryAfter: new Date(Date.now() + 600_000),
    } as never);
    meterValues(handler, 5, new Date().toISOString());
    expect(socket.of("MeterValues")).toHaveLength(0);
    handler.setBootStatus({ status: "Accepted" });
    handler.flushPendingQueue();
    expect(socket.of("MeterValues")).toHaveLength(1);
  });
});

describe("OCPP 1.6 replay of a message at a lowered TransactionMessageAttempts (#527, §3.7.1)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  /** Two transmissions of a StartTransaction.req failed, then the link drops:
   *  the offline queue holds the message with a count of 2. */
  async function startFailedTwiceThenClosed() {
    const station = setup();
    const { socket, connector, handler } = station;
    handler.sendTransactionEvent({
      phase: "started",
      transaction: connector.transaction!,
      connectorId: 1,
    });
    socket.callError(socket.last().id);
    await vi.advanceTimersByTimeAsync(60_000);
    socket.callError(socket.last().id);
    socket.connected = false;
    handler.onWebSocketClosed();
    socket.connected = true;
    return station;
  }

  it("discards with a notice rather than sends a replay that already met the limit", async () => {
    const { socket, connector, chargePoint, handler, discarded } =
      await startFailedTwiceThenClosed();

    chargePoint.configuration.transactionMessageAttempts.mockReturnValue(2);
    handler.flushPendingQueue();

    expect(socket.of("StartTransaction")).toHaveLength(2);
    expect(discarded).toEqual([
      {
        connectorId: 1,
        transactionId: "0",
        action: "StartTransaction",
        reason: "callError",
        attempts: 2,
      },
    ]);
    // As after a last attempt: the transaction goes on without a conf.
    expect(connector.status).toBe(OCPPStatus.Charging);

    handler.flushPendingQueue();
    expect(socket.of("StartTransaction")).toHaveLength(2);
    expect(discarded).toHaveLength(1);
  });

  it("gives one notice for a Start over the limit whose transaction stopped, and leaves the connector alone", async () => {
    const { socket, connector, chargePoint, handler, discarded } =
      await startFailedTwiceThenClosed();
    connector.transaction!.stopTime = new Date("2026-10-30T11:00:00.000Z");

    chargePoint.configuration.transactionMessageAttempts.mockReturnValue(2);
    handler.flushPendingQueue();

    expect(socket.of("StartTransaction")).toHaveLength(2);
    expect(discarded).toMatchObject([{ attempts: 2 }]);
    expect(chargePoint.updateConnectorStatus).not.toHaveBeenCalled();
  });

  it("still replays a message below the limit", async () => {
    const { socket, chargePoint, handler, discarded } =
      await startFailedTwiceThenClosed();

    chargePoint.configuration.transactionMessageAttempts.mockReturnValue(3);
    handler.flushPendingQueue();

    expect(socket.of("StartTransaction")).toHaveLength(3);
    expect(discarded).toEqual([]);
  });

  it("reports a StopTransaction with its id and goes on with the next message", async () => {
    const { socket, connector, chargePoint, handler, discarded } = setup();
    handler.sendTransactionEvent({
      phase: "ended",
      transaction: transaction({
        id: 42,
        meterStop: 1_000,
        stopTime: new Date("2026-10-30T11:00:00.000Z"),
      }),
      connectorId: 1,
    });
    socket.callError(socket.last().id);
    socket.connected = false;
    handler.onWebSocketClosed();
    handler.sendTransactionEvent({
      phase: "started",
      transaction: connector.transaction!,
      connectorId: 1,
    });
    socket.connected = true;

    chargePoint.configuration.transactionMessageAttempts.mockReturnValue(1);
    handler.flushPendingQueue();

    expect(socket.of("StopTransaction")).toHaveLength(1);
    expect(discarded).toMatchObject([
      { action: "StopTransaction", transactionId: "42", attempts: 1 },
    ]);
    expect(socket.of("StartTransaction")).toHaveLength(1);
  });

  it.each([0, 1])(
    "with the limit at %i, a message never transmitted still goes out",
    (limit) => {
      const { socket, connector, chargePoint, handler, discarded } = setup();
      socket.connected = false;
      handler.sendTransactionEvent({
        phase: "started",
        transaction: connector.transaction!,
        connectorId: 1,
      });
      expect(socket.of("StartTransaction")).toHaveLength(0);
      socket.connected = true;

      chargePoint.configuration.transactionMessageAttempts.mockReturnValue(
        limit,
      );
      handler.flushPendingQueue();

      expect(socket.of("StartTransaction")).toHaveLength(1);
      expect(discarded).toEqual([]);
    },
  );

  it("discards a resend waiting out its interval when the limit drops, with its last error", async () => {
    const { socket, connector, chargePoint, handler, discarded } = setup();
    handler.sendTransactionEvent({
      phase: "started",
      transaction: connector.transaction!,
      connectorId: 1,
    });
    socket.callError(socket.last().id, "FormationViolation");

    chargePoint.configuration.transactionMessageAttempts.mockReturnValue(1);
    await vi.advanceTimersByTimeAsync(60_000);

    expect(socket.of("StartTransaction")).toHaveLength(1);
    expect(discarded).toEqual([
      {
        connectorId: 1,
        transactionId: "0",
        action: "StartTransaction",
        reason: "callError",
        errorCode: "FormationViolation",
        attempts: 1,
      },
    ]);
    expect(connector.status).toBe(OCPPStatus.Charging);
  });

  it("discards a resend waiting in the serial queue when the limit drops", async () => {
    const { socket, connector, chargePoint, handler, discarded } = setup();
    handler.sendTransactionEvent({
      phase: "started",
      transaction: connector.transaction!,
      connectorId: 1,
    });
    socket.callError(socket.last().id);
    await vi.advanceTimersByTimeAsync(59_000);
    handler.sendHeartbeat();
    await vi.advanceTimersByTimeAsync(1_000);

    chargePoint.configuration.transactionMessageAttempts.mockReturnValue(1);
    socket.callResult(socket.last().id, {
      currentTime: "2026-10-30T10:00:00.000Z",
    });

    expect(socket.of("StartTransaction")).toHaveLength(1);
    expect(discarded).toMatchObject([
      { action: "StartTransaction", attempts: 1 },
    ]);
  });

  it("a CALL sent while the discard moves the connector leaves it once and keeps the queue in order", async () => {
    const { socket, connector, chargePoint, handler, discarded } = setup();
    handler.sendTransactionEvent({
      phase: "started",
      transaction: connector.transaction!,
      connectorId: 1,
    });
    socket.callError(socket.last().id);
    await vi.advanceTimersByTimeAsync(59_000);
    handler.sendHeartbeat();
    await vi.advanceTimersByTimeAsync(1_000);
    handler.sendHeartbeat();
    // As the StatusNotification a real status change sends.
    chargePoint.updateConnectorStatus.mockImplementation(
      (_id: number, status: OCPPStatus) => {
        connector.status = status;
        handler.sendHeartbeat();
      },
    );

    chargePoint.configuration.transactionMessageAttempts.mockReturnValue(1);
    socket.callResult(socket.last().id, {
      currentTime: "2026-10-30T10:00:00.000Z",
    });

    expect(discarded).toHaveLength(1);
    expect(socket.written.map((w) => w.action)).toEqual([
      "StartTransaction",
      "Heartbeat",
      "Heartbeat",
    ]);
    socket.callResult(socket.last().id, {
      currentTime: "2026-10-30T10:00:00.000Z",
    });
    expect(socket.of("Heartbeat")).toHaveLength(3);
  });

  it("still sends a resend below a limit that dropped", async () => {
    const { socket, connector, chargePoint, handler, discarded } = setup({
      attempts: 5,
    });
    handler.sendTransactionEvent({
      phase: "started",
      transaction: connector.transaction!,
      connectorId: 1,
    });
    socket.callError(socket.last().id);

    chargePoint.configuration.transactionMessageAttempts.mockReturnValue(2);
    await vi.advanceTimersByTimeAsync(60_000);

    expect(socket.of("StartTransaction")).toHaveLength(2);
    expect(discarded).toEqual([]);
  });

  it("a limit of 0 counts as 1 for a message transmitted once", () => {
    const { socket, connector, chargePoint, handler, discarded } = setup();
    handler.sendTransactionEvent({
      phase: "started",
      transaction: connector.transaction!,
      connectorId: 1,
    });
    socket.callError(socket.last().id);
    socket.connected = false;
    handler.onWebSocketClosed();
    socket.connected = true;

    chargePoint.configuration.transactionMessageAttempts.mockReturnValue(0);
    handler.flushPendingQueue();

    expect(socket.of("StartTransaction")).toHaveLength(1);
    expect(discarded).toMatchObject([{ attempts: 1 }]);
  });
});

describe("OCPP 1.6 transactionMessageRejected and the resend timer (#527)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("a listener closing the link salvages the resend: no timer outlives the close", () => {
    const { socket, connector, chargePoint, handler } = setup();
    chargePoint.notifyTransactionMessageRejected.mockImplementation(() => {
      socket.connected = false;
      handler.onWebSocketClosed();
      return 1;
    });
    handler.sendTransactionEvent({
      phase: "started",
      transaction: connector.transaction!,
      connectorId: 1,
    });

    socket.callError(socket.last().id);

    expect(vi.getTimerCount()).toBe(0);
    socket.connected = true;
    handler.flushPendingQueue();
    expect(socket.of("StartTransaction")).toHaveLength(2);
  });

  it("a listener still sees the notice before the resend, with no interval to wait", async () => {
    const { socket, connector, chargePoint, handler, discarded } = setup({
      interval: 0,
    });
    const writtenAtNotice: number[] = [];
    chargePoint.notifyTransactionMessageRejected.mockImplementation(() =>
      writtenAtNotice.push(socket.of("StartTransaction").length),
    );
    handler.sendTransactionEvent({
      phase: "started",
      transaction: connector.transaction!,
      connectorId: 1,
    });

    socket.callError(socket.last().id);
    await vi.advanceTimersByTimeAsync(0);

    expect(writtenAtNotice).toEqual([1]);
    expect(socket.of("StartTransaction")).toHaveLength(2);
    expect(discarded).toEqual([]);
  });

  it("the last attempt still reports the rejection before the discard", () => {
    const { socket, connector, chargePoint, handler } = setup({ attempts: 1 });
    const order: string[] = [];
    chargePoint.notifyTransactionMessageRejected.mockImplementation(() =>
      order.push("rejected"),
    );
    chargePoint.notifyTransactionMessageDiscarded.mockImplementation(() =>
      order.push("discarded"),
    );
    handler.sendTransactionEvent({
      phase: "started",
      transaction: connector.transaction!,
      connectorId: 1,
    });

    socket.callError(socket.last().id);

    expect(order).toEqual(["rejected", "discarded"]);
  });
});

describe("OCPP 1.6 transactionMessageDiscarded listener changing the transaction (#527)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const replacements: Array<[string, () => Transaction | null]> = [
    [
      "starts another one",
      () => transaction({ startTime: new Date("2026-10-30T10:05:00.000Z") }),
    ],
    ["stops it", () => null],
  ];

  it.each(replacements)(
    "after a last attempt: a listener that %s keeps the connector out of Charging",
    (_name, replacement) => {
      const { socket, connector, chargePoint, handler, discarded } = setup({
        attempts: 1,
      });
      chargePoint.notifyTransactionMessageDiscarded.mockImplementation(() => {
        connector.transaction = replacement();
        return discarded.length;
      });
      handler.sendTransactionEvent({
        phase: "started",
        transaction: connector.transaction!,
        connectorId: 1,
      });
      socket.callError(socket.last().id);

      expect(
        chargePoint.notifyTransactionMessageDiscarded,
      ).toHaveBeenCalledOnce();
      expect(chargePoint.updateConnectorStatus).not.toHaveBeenCalled();
      expect(connector.status).toBe(OCPPStatus.Preparing);
    },
  );

  it.each(replacements)(
    "at a lowered limit: a listener that %s keeps the connector out of Charging",
    async (_name, replacement) => {
      const { socket, connector, chargePoint, handler, discarded } = setup();
      chargePoint.notifyTransactionMessageDiscarded.mockImplementation(() => {
        connector.transaction = replacement();
        return discarded.length;
      });
      handler.sendTransactionEvent({
        phase: "started",
        transaction: connector.transaction!,
        connectorId: 1,
      });
      socket.callError(socket.last().id);
      chargePoint.configuration.transactionMessageAttempts.mockReturnValue(1);
      await vi.advanceTimersByTimeAsync(60_000);

      expect(
        chargePoint.notifyTransactionMessageDiscarded,
      ).toHaveBeenCalledOnce();
      expect(chargePoint.updateConnectorStatus).not.toHaveBeenCalled();
      expect(connector.status).toBe(OCPPStatus.Preparing);
    },
  );
});

/**
 * #727, 1.6 errata 3.18 (Part 2 §4.8): once the station will not learn the
 * id of its StartTransaction.req (a timeout, a discard, a restart that lost
 * it), the transaction's messages carry `transactionId: -1`. A CSMS-issued 0
 * stays 0 (errata 3.54, #328).
 */
describe("OCPP 1.6 transaction messages without a CSMS id carry -1 (#727)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const ended = (overrides: Partial<Transaction> = {}) =>
    transaction({
      startUnanswered: true,
      meterStop: 1_000,
      stopTime: new Date("2026-10-30T11:00:00.000Z"),
      ...overrides,
    });
  const idOf = (w: { payload: unknown }) =>
    (w.payload as { transactionId?: number }).transactionId;

  it("a StartTransaction.req that timed out: the Stop built after it, and the Stop queued behind it, carry -1", async () => {
    const { socket, connector, handler } = setup();
    connector.transaction = transaction({ startUnanswered: true });
    handler.sendTransactionEvent({
      phase: "started",
      transaction: connector.transaction,
      connectorId: 1,
    });
    // Built while the Start is in flight: queued behind it with the `0`.
    handler.sendTransactionEvent({
      phase: "ended",
      transaction: ended(),
      connectorId: 1,
    });
    expect(socket.of("StopTransaction")).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(30_000);

    expect(socket.of("StartTransaction")).toHaveLength(1);
    expect(socket.of("StopTransaction").map(idOf)).toEqual([-1]);

    // Built after the timeout: no Start is on its way any more.
    socket.callResult(socket.last().id, { idTagInfo: { status: "Accepted" } });
    handler.sendTransactionEvent({
      phase: "ended",
      transaction: ended(),
      connectorId: 1,
    });
    expect(socket.of("StopTransaction").map(idOf)).toEqual([-1, -1]);
  });

  it("a conf that arrives after the timeout gives the later messages its id", async () => {
    const { socket, connector, handler } = setup();
    connector.transaction = transaction({ startUnanswered: true });
    handler.sendTransactionEvent({
      phase: "started",
      transaction: connector.transaction,
      connectorId: 1,
    });
    const start = socket.last();
    await vi.advanceTimersByTimeAsync(30_000);
    socket.callResult(start.id, {
      transactionId: 727,
      idTagInfo: { status: "Accepted" },
    });

    handler.sendTransactionEvent({
      phase: "ended",
      transaction: ended({ id: 727, startUnanswered: undefined }),
      connectorId: 1,
    });

    expect(socket.of("StopTransaction").map(idOf)).toEqual([727]);
  });

  it("a restored transaction whose StartTransaction.req was lost: its Stop carries -1", () => {
    const { socket, handler } = setup();

    handler.sendTransactionEvent({
      phase: "ended",
      transaction: ended(),
      connectorId: 1,
    });

    expect(socket.of("StopTransaction").map(idOf)).toEqual([-1]);
  });

  it("a Start still waiting for its answer leaves the Stop on the placeholder, which its conf then replaces", () => {
    const { socket, connector, handler } = setup();
    connector.transaction = transaction({ startUnanswered: true });
    handler.sendTransactionEvent({
      phase: "started",
      transaction: connector.transaction,
      connectorId: 1,
    });
    const start = socket.last();
    handler.sendTransactionEvent({
      phase: "ended",
      transaction: ended(),
      connectorId: 1,
    });

    socket.callResult(start.id, {
      transactionId: 9,
      idTagInfo: { status: "Accepted" },
    });

    expect(socket.of("StopTransaction").map(idOf)).toEqual([9]);
  });

  it("a timed-out Start lets its transaction go on to Charging, as a discarded one does", async () => {
    const { socket, connector, handler } = setup();
    connector.transaction = transaction({ startUnanswered: true });
    handler.sendTransactionEvent({
      phase: "started",
      transaction: connector.transaction,
      connectorId: 1,
    });
    expect(socket.of("StartTransaction")).toHaveLength(1);
    expect(connector.status).toBe(OCPPStatus.Preparing);

    await vi.advanceTimersByTimeAsync(30_000);

    expect(connector.status).toBe(OCPPStatus.Charging);
  });

  it("a Start of another connector with the same tag and time does not make this one's Start live", () => {
    const { socket, connector, handler } = setup();
    connector.transaction = transaction({ startUnanswered: true });
    handler.sendTransactionEvent({
      phase: "started",
      transaction: connector.transaction,
      connectorId: 1,
    });
    // Connector 2's Start was lost in a restart: its Stop is built while
    // connector 1's Start (same idTag and timestamp) is in flight.
    handler.sendTransactionEvent({
      phase: "ended",
      transaction: ended({ connectorId: 2 }),
      connectorId: 2,
    });

    socket.callResult(socket.last().id, {
      transactionId: 5,
      idTagInfo: { status: "Accepted" },
    });

    expect(socket.of("StopTransaction").map(idOf)).toEqual([-1]);
  });

  it("a conf for a transaction that no longer runs and nothing waits on is not recorded", async () => {
    const { socket, connector, handler } = setup();
    connector.transaction = transaction({ startUnanswered: true });
    handler.sendTransactionEvent({
      phase: "started",
      transaction: connector.transaction,
      connectorId: 1,
    });
    const start = socket.last();
    await vi.advanceTimersByTimeAsync(30_000);
    handler.sendTransactionEvent({
      phase: "ended",
      transaction: ended(),
      connectorId: 1,
    });
    expect(socket.of("StopTransaction").map(idOf)).toEqual([-1]);
    connector.transaction = null;

    socket.callResult(start.id, {
      transactionId: 727,
      idTagInfo: { status: "Accepted" },
    });

    const outcomes = (
      handler as unknown as { _startOutcomes: Map<string, number> }
    )._startOutcomes;
    // The Stop consumed the timeout's -1; the late conf adds nothing.
    expect(outcomes.size).toBe(0);
  });

  it("a conf still remembered while a Stop waits on it, even once the transaction ended", () => {
    const { socket, connector, handler } = setup();
    connector.transaction = transaction({ startUnanswered: true });
    handler.sendTransactionEvent({
      phase: "started",
      transaction: connector.transaction,
      connectorId: 1,
    });
    const start = socket.last();
    handler.sendTransactionEvent({
      phase: "ended",
      transaction: ended(),
      connectorId: 1,
    });
    connector.transaction = null;

    socket.callResult(start.id, {
      transactionId: 9,
      idTagInfo: { status: "Accepted" },
    });

    expect(socket.of("StopTransaction").map(idOf)).toEqual([9]);
  });

  it("a timed-out Start leaves no outcome behind once the Stop built after it went out", async () => {
    const { socket, connector, handler } = setup();
    connector.transaction = transaction({ startUnanswered: true });
    handler.sendTransactionEvent({
      phase: "started",
      transaction: connector.transaction,
      connectorId: 1,
    });
    await vi.advanceTimersByTimeAsync(30_000);
    handler.sendTransactionEvent({
      phase: "ended",
      transaction: ended(),
      connectorId: 1,
    });
    expect(socket.of("StopTransaction").map(idOf)).toEqual([-1]);

    const outcomes = (
      handler as unknown as { _startOutcomes: Map<string, number> }
    )._startOutcomes;
    // The Stop carried -1 itself and holds no startRef: nothing consumes an
    // entry, so none is recorded (#847).
    expect(outcomes.size).toBe(0);
  });

  it("two connectors with the same tag and start time: the offline queue replays each Stop with its own Start's id", () => {
    const { socket, connector, connector2, handler } = setup();
    const same = { startUnanswered: true };
    connector.transaction = transaction(same);
    connector2.transaction = transaction({ ...same, connectorId: 2 });
    socket.connected = false;
    handler.onWebSocketClosed();
    for (const [c, id] of [
      [connector2, 2],
      [connector, 1],
    ] as const) {
      handler.sendTransactionEvent({
        phase: "started",
        transaction: c.transaction!,
        connectorId: id,
      });
    }
    for (const id of [2, 1]) {
      handler.sendTransactionEvent({
        phase: "ended",
        transaction: ended({ connectorId: id }),
        connectorId: id,
      });
    }

    socket.connected = true;
    handler.flushPendingQueue();
    const answer = (transactionId: number) =>
      socket.callResult(socket.last().id, {
        transactionId,
        idTagInfo: { status: "Accepted" },
      });
    // Starts go out in the order they were queued: connector 2, then 1.
    expect(socket.of("StartTransaction")).toHaveLength(1);
    answer(222);
    expect(socket.of("StartTransaction")).toHaveLength(2);
    answer(111);

    // One CALL at a time: the second Stop goes once the first is answered.
    expect(socket.of("StopTransaction")).toHaveLength(1);
    socket.callResult(socket.last().id, {});
    const stops = socket.of("StopTransaction");
    expect(stops).toHaveLength(2);
    // Queued Stop 2 then Stop 1: each takes the id of its own connector.
    expect(stops.map((w) => idOf(w))).toEqual([222, 111]);
  });

  it("a CSMS-issued 0 stays 0", () => {
    const { socket, handler } = setup();

    handler.sendTransactionEvent({
      phase: "ended",
      transaction: ended({ startUnanswered: undefined }),
      connectorId: 1,
    });

    expect(socket.of("StopTransaction").map(idOf)).toEqual([0]);
  });
});
