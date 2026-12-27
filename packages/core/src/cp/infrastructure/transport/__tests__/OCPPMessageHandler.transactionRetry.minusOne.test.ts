import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OCPPStatus } from "../../../domain/types/OcppTypes";
import type { Transaction } from "../../../domain/connector/Transaction";
import { transaction, setup } from "./transactionRetryKit";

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

  it("a StartTransaction.req whose last attempt timed out: the Stop built after it, and the Stop queued behind it, carry -1", async () => {
    const { socket, connector, handler } = setup({ attempts: 1 });
    connector.transaction = transaction({ startUnanswered: true });
    handler.publish({
      kind: "transaction",
      lifecycle: {
        phase: "started",
        transaction: connector.transaction,
        connectorId: 1,
      },
    });
    // Built while the Start is in flight: queued behind it with the `0`.
    handler.publish({
      kind: "transaction",
      lifecycle: {
        phase: "ended",
        transaction: ended(),
        connectorId: 1,
      },
    });
    expect(socket.of("StopTransaction")).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(30_000);

    expect(socket.of("StartTransaction")).toHaveLength(1);
    expect(socket.of("StopTransaction").map(idOf)).toEqual([-1]);

    // Built after the discard: no Start is on its way any more.
    socket.callResult(socket.last().id, { idTagInfo: { status: "Accepted" } });
    handler.publish({
      kind: "transaction",
      lifecycle: {
        phase: "ended",
        transaction: ended(),
        connectorId: 1,
      },
    });
    expect(socket.of("StopTransaction").map(idOf)).toEqual([-1, -1]);
  });

  it("a conf that arrives after the timeout gives the later messages its id", async () => {
    const { socket, connector, handler } = setup();
    connector.transaction = transaction({ startUnanswered: true });
    handler.publish({
      kind: "transaction",
      lifecycle: {
        phase: "started",
        transaction: connector.transaction,
        connectorId: 1,
      },
    });
    const start = socket.last();
    await vi.advanceTimersByTimeAsync(30_000);
    socket.callResult(start.id, {
      transactionId: 727,
      idTagInfo: { status: "Accepted" },
    });

    handler.publish({
      kind: "transaction",
      lifecycle: {
        phase: "ended",
        transaction: ended({ id: 727, startUnanswered: undefined }),
        connectorId: 1,
      },
    });

    expect(socket.of("StopTransaction").map(idOf)).toEqual([727]);
  });

  it("a restored transaction whose StartTransaction.req was lost: its Stop carries -1", () => {
    const { socket, handler } = setup();

    handler.publish({
      kind: "transaction",
      lifecycle: {
        phase: "ended",
        transaction: ended(),
        connectorId: 1,
      },
    });

    expect(socket.of("StopTransaction").map(idOf)).toEqual([-1]);
  });

  it("a Start still waiting for its answer leaves the Stop on the placeholder, which its conf then replaces", () => {
    const { socket, connector, handler } = setup();
    connector.transaction = transaction({ startUnanswered: true });
    handler.publish({
      kind: "transaction",
      lifecycle: {
        phase: "started",
        transaction: connector.transaction,
        connectorId: 1,
      },
    });
    const start = socket.last();
    handler.publish({
      kind: "transaction",
      lifecycle: {
        phase: "ended",
        transaction: ended(),
        connectorId: 1,
      },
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
    handler.publish({
      kind: "transaction",
      lifecycle: {
        phase: "started",
        transaction: connector.transaction,
        connectorId: 1,
      },
    });
    expect(socket.of("StartTransaction")).toHaveLength(1);
    expect(connector.status).toBe(OCPPStatus.Preparing);

    await vi.advanceTimersByTimeAsync(30_000);

    expect(connector.status).toBe(OCPPStatus.Charging);
  });

  it("a Start of another connector with the same tag and time does not make this one's Start live", () => {
    const { socket, connector, handler } = setup();
    connector.transaction = transaction({ startUnanswered: true });
    handler.publish({
      kind: "transaction",
      lifecycle: {
        phase: "started",
        transaction: connector.transaction,
        connectorId: 1,
      },
    });
    // Connector 2's Start was lost in a restart: its Stop is built while
    // connector 1's Start (same idTag and timestamp) is in flight.
    handler.publish({
      kind: "transaction",
      lifecycle: {
        phase: "ended",
        transaction: ended({ connectorId: 2 }),
        connectorId: 2,
      },
    });

    socket.callResult(socket.last().id, {
      transactionId: 5,
      idTagInfo: { status: "Accepted" },
    });

    expect(socket.of("StopTransaction").map(idOf)).toEqual([-1]);
  });

  it("a conf for a transaction that no longer runs and nothing waits on is not recorded", async () => {
    const { socket, connector, handler } = setup({ attempts: 1 });
    connector.transaction = transaction({ startUnanswered: true });
    handler.publish({
      kind: "transaction",
      lifecycle: {
        phase: "started",
        transaction: connector.transaction,
        connectorId: 1,
      },
    });
    const start = socket.last();
    await vi.advanceTimersByTimeAsync(30_000);
    handler.publish({
      kind: "transaction",
      lifecycle: {
        phase: "ended",
        transaction: ended(),
        connectorId: 1,
      },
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
    // The Stop consumed the discard's -1; the late conf adds nothing.
    expect(outcomes.size).toBe(0);
  });

  it("a conf still remembered while a Stop waits on it, even once the transaction ended", () => {
    const { socket, connector, handler } = setup();
    connector.transaction = transaction({ startUnanswered: true });
    handler.publish({
      kind: "transaction",
      lifecycle: {
        phase: "started",
        transaction: connector.transaction,
        connectorId: 1,
      },
    });
    const start = socket.last();
    handler.publish({
      kind: "transaction",
      lifecycle: {
        phase: "ended",
        transaction: ended(),
        connectorId: 1,
      },
    });
    connector.transaction = null;

    socket.callResult(start.id, {
      transactionId: 9,
      idTagInfo: { status: "Accepted" },
    });

    expect(socket.of("StopTransaction").map(idOf)).toEqual([9]);
  });

  it("a discarded Start leaves no outcome behind once the Stop built after it went out", async () => {
    const { socket, connector, handler } = setup({ attempts: 1 });
    connector.transaction = transaction({ startUnanswered: true });
    handler.publish({
      kind: "transaction",
      lifecycle: {
        phase: "started",
        transaction: connector.transaction,
        connectorId: 1,
      },
    });
    await vi.advanceTimersByTimeAsync(30_000);
    handler.publish({
      kind: "transaction",
      lifecycle: {
        phase: "ended",
        transaction: ended(),
        connectorId: 1,
      },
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
      handler.publish({
        kind: "transaction",
        lifecycle: {
          phase: "started",
          transaction: c.transaction!,
          connectorId: id,
        },
      });
    }
    for (const id of [2, 1]) {
      handler.publish({
        kind: "transaction",
        lifecycle: {
          phase: "ended",
          transaction: ended({ connectorId: id }),
          connectorId: id,
        },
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

    handler.publish({
      kind: "transaction",
      lifecycle: {
        phase: "ended",
        transaction: ended({ startUnanswered: undefined }),
        connectorId: 1,
      },
    });

    expect(socket.of("StopTransaction").map(idOf)).toEqual([0]);
  });
});
