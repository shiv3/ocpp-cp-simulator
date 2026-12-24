import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OCPPStatus } from "../../../domain/types/OcppTypes";
import type { Transaction } from "../../../domain/connector/Transaction";
import { transaction, setup } from "./transactionRetryKit";

describe("OCPP 1.6 replay of a message at a lowered TransactionMessageAttempts (#527, §3.7.1)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  /** Two transmissions of a StartTransaction.req failed, then the link drops:
   *  the offline queue holds the message with a count of 2. */
  async function startFailedTwiceThenClosed() {
    const station = setup();
    const { socket, connector, handler } = station;
    handler.publish({
      kind: "transaction",
      lifecycle: {
        phase: "started",
        transaction: connector.transaction!,
        connectorId: 1,
      },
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
    handler.publish({
      kind: "transaction",
      lifecycle: {
        phase: "ended",
        transaction: transaction({
          id: 42,
          meterStop: 1_000,
          stopTime: new Date("2026-10-30T11:00:00.000Z"),
        }),
        connectorId: 1,
      },
    });
    socket.callError(socket.last().id);
    socket.connected = false;
    handler.onWebSocketClosed();
    handler.publish({
      kind: "transaction",
      lifecycle: {
        phase: "started",
        transaction: connector.transaction!,
        connectorId: 1,
      },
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
      handler.publish({
        kind: "transaction",
        lifecycle: {
          phase: "started",
          transaction: connector.transaction!,
          connectorId: 1,
        },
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
    handler.publish({
      kind: "transaction",
      lifecycle: {
        phase: "started",
        transaction: connector.transaction!,
        connectorId: 1,
      },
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
    handler.publish({
      kind: "transaction",
      lifecycle: {
        phase: "started",
        transaction: connector.transaction!,
        connectorId: 1,
      },
    });
    socket.callError(socket.last().id);
    await vi.advanceTimersByTimeAsync(59_000);
    handler.publish({ kind: "heartbeat" });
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
    handler.publish({
      kind: "transaction",
      lifecycle: {
        phase: "started",
        transaction: connector.transaction!,
        connectorId: 1,
      },
    });
    socket.callError(socket.last().id);
    await vi.advanceTimersByTimeAsync(59_000);
    handler.publish({ kind: "heartbeat" });
    await vi.advanceTimersByTimeAsync(1_000);
    handler.publish({ kind: "heartbeat" });
    // As the StatusNotification a real status change sends.
    chargePoint.updateConnectorStatus.mockImplementation(
      (_id: number, status: OCPPStatus) => {
        connector.status = status;
        handler.publish({ kind: "heartbeat" });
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
    handler.publish({
      kind: "transaction",
      lifecycle: {
        phase: "started",
        transaction: connector.transaction!,
        connectorId: 1,
      },
    });
    socket.callError(socket.last().id);

    chargePoint.configuration.transactionMessageAttempts.mockReturnValue(2);
    await vi.advanceTimersByTimeAsync(60_000);

    expect(socket.of("StartTransaction")).toHaveLength(2);
    expect(discarded).toEqual([]);
  });

  it("a limit of 0 counts as 1 for a message transmitted once", () => {
    const { socket, connector, chargePoint, handler, discarded } = setup();
    handler.publish({
      kind: "transaction",
      lifecycle: {
        phase: "started",
        transaction: connector.transaction!,
        connectorId: 1,
      },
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
    handler.publish({
      kind: "transaction",
      lifecycle: {
        phase: "started",
        transaction: connector.transaction!,
        connectorId: 1,
      },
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
    handler.publish({
      kind: "transaction",
      lifecycle: {
        phase: "started",
        transaction: connector.transaction!,
        connectorId: 1,
      },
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
    handler.publish({
      kind: "transaction",
      lifecycle: {
        phase: "started",
        transaction: connector.transaction!,
        connectorId: 1,
      },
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
      handler.publish({
        kind: "transaction",
        lifecycle: {
          phase: "started",
          transaction: connector.transaction!,
          connectorId: 1,
        },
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
      handler.publish({
        kind: "transaction",
        lifecycle: {
          phase: "started",
          transaction: connector.transaction!,
          connectorId: 1,
        },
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
