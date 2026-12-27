import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OCPPStatus } from "../../../domain/types/OcppTypes";
import { transaction, setup } from "./transactionRetryKit";

describe("OCPP 1.6 transaction message CALLERROR retry (#527, §3.7.1)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("resends StartTransaction after interval x1, then x2, then discards it", async () => {
    const { socket, connector, chargePoint, handler, rejected, discarded } =
      setup();
    handler.publish({
      kind: "transaction",
      lifecycle: {
        phase: "started",
        transaction: connector.transaction!,
        connectorId: 1,
      },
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
    handler.publish({
      kind: "transaction",
      lifecycle: {
        phase: "started",
        transaction: connector.transaction!,
        connectorId: 1,
      },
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
      handler.publish({
        kind: "transaction",
        lifecycle: {
          phase: "started",
          transaction: connector.transaction!,
          connectorId: 1,
        },
      });
      socket.callError(socket.last().id);
      expect(discarded).toMatchObject([{ attempts: 1 }]);
      vi.runAllTimers();
      expect(socket.of("StartTransaction")).toHaveLength(1);
    }
  });

  it("a negative TransactionMessageRetryInterval resends at once", async () => {
    const { socket, connector, handler } = setup({ interval: -5 });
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
    handler.publish({
      kind: "transaction",
      lifecycle: {
        phase: "started",
        transaction: connector.transaction!,
        connectorId: 1,
      },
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
    handler.publish({
      kind: "transaction",
      lifecycle: {
        phase: "started",
        transaction: connector.transaction!,
        connectorId: 1,
      },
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
    handler.publish({
      kind: "transaction",
      lifecycle: {
        phase: "started",
        transaction: connector.transaction!,
        connectorId: 1,
      },
    });
    const first = socket.last();
    // Serialized behind the first (§4.1.1): not on the wire yet.
    handler.publish({
      kind: "transaction",
      lifecycle: {
        phase: "ended",
        transaction: {
          ...connector.transaction!,
          stopTime: new Date(),
          meterStop: 10,
        },
        connectorId: 1,
      },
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
    handler.publish({
      kind: "transaction",
      lifecycle: {
        phase: "started",
        transaction: connector.transaction!,
        connectorId: 1,
      },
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
    handler.publish({
      kind: "transaction",
      lifecycle: {
        phase: "started",
        transaction: connector.transaction!,
        connectorId: 1,
      },
    });
    socket.connected = true;
    handler.flushPendingQueue();

    socket.callError(socket.last().id);

    expect(rejected.map((r) => r.attempt)).toEqual([1]);
  });

  it("a StopTransaction.req resend keeps its count across a close too", async () => {
    const { socket, handler, rejected, discarded } = setup({ attempts: 2 });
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
      station.handler.publish({
        kind: "transaction",
        lifecycle: {
          phase: "started",
          transaction: station.connector.transaction!,
          connectorId: 1,
        },
      });
      station.socket.callError(station.socket.last().id);
      return station;
    }

    function stop(station: ReturnType<typeof setup>) {
      station.handler.publish({
        kind: "transaction",
        lifecycle: {
          phase: "ended",
          transaction: stopped(),
          connectorId: 1,
        },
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

    it("a resend that times out keeps the stop waiting; the last one releases it with -1 (#1692)", async () => {
      const station = retrying();
      stop(station);
      const { socket } = station;

      await vi.advanceTimersByTimeAsync(60_000 + 30_000);
      expect(socket.of("StopTransaction")).toHaveLength(0);

      await vi.advanceTimersByTimeAsync(120_000 + 30_000);
      expect(socket.of("StartTransaction")).toHaveLength(3);
      expect(socket.of("StopTransaction").map(idOf)).toEqual([-1]);
      expect(station.discarded).toMatchObject([
        { action: "StartTransaction", reason: "timeout", attempts: 3 },
      ]);
    });

    // #839: the timeout of the last Start resend released its hold; a conf
    // that comes late must not release the hold of a newer resend.
    it("a late answer to a timed-out resend leaves a newer resend's hold alone", async () => {
      const station = retrying();
      const { socket, handler } = station;

      // The Start's resends (attempts 2 and 3) go out after their interval and
      // time out: the message is discarded, so its hold is released.
      await vi.advanceTimersByTimeAsync(60_000 + 30_000 + 120_000);
      expect(socket.of("StartTransaction")).toHaveLength(3);
      const lateStart = socket.last();
      await vi.advanceTimersByTimeAsync(30_000);

      // A newer chain: a Stop answered with CALLERROR holds what follows.
      stop(station);
      expect(socket.of("StopTransaction")).toHaveLength(1);
      socket.callError(socket.last().id);
      handler.publish({
        kind: "transaction",
        lifecycle: {
          phase: "started",
          transaction: transaction({
            connectorId: 1,
            id: 0,
            tagId: "TAG-NEXT",
          }),
          connectorId: 1,
        },
      });
      expect(socket.of("StartTransaction")).toHaveLength(3);

      socket.callResult(lateStart.id, {
        transactionId: 99,
        idTagInfo: { status: "Accepted" },
      });

      // The new Start still waits behind the Stop's resend.
      expect(socket.of("StartTransaction")).toHaveLength(3);
    });

    it("does not hold a CALL that is not transaction-related", async () => {
      const station = retrying();
      stop(station);

      station.handler.publish({ kind: "heartbeat" });

      expect(station.socket.of("Heartbeat")).toHaveLength(1);
      expect(station.socket.of("StopTransaction")).toHaveLength(0);
    });

    it("a StopTransaction.req queued behind the in-flight StartTransaction.req is held when that one fails", async () => {
      const station = setup();
      station.handler.publish({
        kind: "transaction",
        lifecycle: {
          phase: "started",
          transaction: station.connector.transaction!,
          connectorId: 1,
        },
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
      handler.publish({ kind: "heartbeat" });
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
      handler.publish({
        kind: "transaction",
        lifecycle: {
          phase: "ended",
          transaction: stopped(),
          connectorId: 1,
        },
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
      handler.publish({
        kind: "transaction",
        lifecycle: {
          phase: "ended",
          transaction: stopped(),
          connectorId: 1,
        },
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
      connector.transaction = null;

      await vi.advanceTimersByTimeAsync(60_000);

      expect(socket.of("StopTransaction")).toHaveLength(2);
      expect(discarded).toEqual([]);
    });
  });

  it("a CALLERROR after the CALL timed out changes nothing: the transmission failed already (#1692)", async () => {
    const { socket, connector, handler, rejected, discarded } = setup();
    handler.publish({
      kind: "transaction",
      lifecycle: {
        phase: "started",
        transaction: connector.transaction!,
        connectorId: 1,
      },
    });
    const first = socket.last();
    await vi.advanceTimersByTimeAsync(30_000);

    socket.callError(first.id);

    expect(rejected).toMatchObject([{ reason: "timeout", attempt: 1 }]);
    expect(discarded).toEqual([]);
    expect(connector.transaction?.startCallError).toBeUndefined();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(socket.of("StartTransaction")).toHaveLength(2);
  });

  it("a resend's late CALLERROR counts once: the next attempt goes out when it is due (#1692)", async () => {
    const { socket, handler, rejected, discarded } = setup();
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
    await vi.advanceTimersByTimeAsync(60_000);
    const resend = socket.last();
    expect(socket.of("StopTransaction")).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(30_000);

    socket.callError(resend.id);

    expect(rejected.map((r) => r.attempt)).toEqual([1, 2]);
    expect(discarded).toEqual([]);
    await vi.advanceTimersByTimeAsync(119_999);
    expect(socket.of("StopTransaction")).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(socket.of("StopTransaction")).toHaveLength(3);
  });

  it("a CALLRESULT after the CALL timed out still applies to its transaction", async () => {
    const { socket, connector, handler } = setup();
    handler.publish({
      kind: "transaction",
      lifecycle: {
        phase: "started",
        transaction: connector.transaction!,
        connectorId: 1,
      },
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
    handler.publish({
      kind: "transaction",
      lifecycle: {
        phase: "started",
        transaction: connector.transaction!,
        connectorId: 1,
      },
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
    handler.publish({
      kind: "transaction",
      lifecycle: {
        phase: "started",
        transaction: connector.transaction!,
        connectorId: 1,
      },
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
