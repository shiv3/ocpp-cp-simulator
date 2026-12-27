import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OCPPStatus } from "../../../domain/types/OcppTypes";
import { setup, transaction } from "./transactionRetryKit";

/**
 * #1692: a StartTransaction.req, StopTransaction.req or MeterValues.req of a
 * transaction that gets no answer is not lost. After the CALL timeout it is
 * resent as after a CALLERROR (1.6 Part 2 §3.7.1); when the connection goes it
 * waits in the offline queue (§3.7, errata 3.36).
 */
describe("OCPP 1.6 transaction message without an answer (#1692)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  type Station = ReturnType<typeof setup>;
  const start = ({ handler, connector }: Station) =>
    handler.publish({
      kind: "transaction",
      lifecycle: {
        phase: "started",
        transaction: connector.transaction!,
        connectorId: 1,
      },
    });
  const stop = ({ handler }: Station, id = 42) =>
    handler.publish({
      kind: "transaction",
      lifecycle: {
        phase: "ended",
        transaction: transaction({
          id,
          ...(id === 0 && { startUnanswered: true }),
          meterStop: 1_000,
          stopTime: new Date("2026-10-30T11:00:00.000Z"),
        }),
        connectorId: 1,
      },
    });
  const reconnect = ({ handler, socket }: Station) => {
    socket.connected = false;
    handler.onWebSocketClosed();
    socket.connected = true;
    handler.flushPendingQueue();
  };
  const accepted = (transactionId?: number) => ({
    ...(transactionId !== undefined && { transactionId }),
    idTagInfo: { status: "Accepted" },
  });
  const idOf = (w: { payload: unknown }) =>
    (w.payload as { transactionId?: number }).transactionId;

  it("a timeout is a failed transmission: resent after interval x1, then x2, then discarded", async () => {
    const station = setup();
    const { socket, rejected, discarded } = station;
    stop(station);
    const first = socket.last();

    await vi.advanceTimersByTimeAsync(30_000 + 59_999);
    expect(socket.written).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(socket.written).toHaveLength(2);
    expect(socket.last().payload).toEqual(first.payload);
    // OCPP-J errata 3.1 allows the id of the original; the station uses a
    // new one, as after a CALLERROR.
    expect(socket.last().id).not.toBe(first.id);

    await vi.advanceTimersByTimeAsync(30_000 + 120_000);
    expect(socket.written).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(600_000);
    expect(socket.written).toHaveLength(3);
    const failure = { action: "StopTransaction", reason: "timeout" };
    expect(rejected).toMatchObject(
      [1, 2, 3].map((attempt) => ({ ...failure, attempt })),
    );
    expect(discarded).toMatchObject([{ ...failure, attempts: 3 }]);
  });

  it("a late answer settles the message: the resend that waits never goes out, what waited behind it does", async () => {
    const station = setup();
    const { socket, connector } = station;
    start(station);
    const first = socket.last();
    stop(station, 0);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(socket.written).toHaveLength(1);

    socket.callResult(first.id, accepted(7));

    expect(connector.transactionId).toBe(7);
    expect(socket.of("StopTransaction").map(idOf)).toEqual([7]);
    socket.callResult(socket.last().id, accepted());
    await vi.advanceTimersByTimeAsync(600_000);
    expect(socket.written).toHaveLength(2);
  });

  it("two answers to one message: the first counts, whatever the second says", async () => {
    const station = setup();
    const { socket, connector, rejected } = station;
    start(station);
    const first = socket.last();
    await vi.advanceTimersByTimeAsync(30_000 + 60_000);
    const second = socket.last();
    expect(second.id).not.toBe(first.id);

    socket.callResult(first.id, accepted(7));
    socket.callResult(second.id, accepted(8));
    expect(connector.transactionId).toBe(7);

    const other = setup();
    stop(other);
    const original = other.socket.last();
    await vi.advanceTimersByTimeAsync(30_000 + 60_000);
    other.socket.callResult(original.id, accepted());
    other.socket.callError(other.socket.last().id);
    await vi.advanceTimersByTimeAsync(600_000);
    expect(other.socket.written).toHaveLength(2);
    expect(rejected).toHaveLength(1);
    expect(other.rejected).toHaveLength(1);
  });

  it("a Start without an answer lets its transaction charge while it is resent", async () => {
    const station = setup();
    start(station);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(station.connector.status).toBe(OCPPStatus.Charging);
  });

  it.each([
    ["at once", 0],
    ["while its resend waits", 40_000],
  ])("a connection lost %s: delivered after the reconnect", async (_, ms) => {
    const station = setup();
    const { socket, discarded } = station;
    stop(station);
    const first = socket.last();
    await vi.advanceTimersByTimeAsync(ms);

    reconnect(station);

    expect(socket.of("StopTransaction")).toHaveLength(2);
    expect(socket.last().payload).toEqual(first.payload);
    socket.callResult(socket.last().id, accepted());
    await vi.advanceTimersByTimeAsync(600_000);
    expect(socket.written).toHaveLength(2);
    expect(discarded).toEqual([]);
  });

  it("a connection lost with a Start on the wire: the Start again, then its Stop with the new id", () => {
    const station = setup();
    const { socket } = station;
    start(station);
    stop(station, 0);

    reconnect(station);

    expect(socket.written.map((w) => w.action)).toEqual([
      "StartTransaction",
      "StartTransaction",
    ]);
    socket.callResult(socket.last().id, accepted(9));
    expect(socket.of("StopTransaction").map(idOf)).toEqual([9]);
  });

  it("a connection that keeps dropping is no failure to process the message: it is never discarded", () => {
    const station = setup({ attempts: 1 });
    stop(station);
    for (let i = 0; i < 5; i++) reconnect(station);
    expect(station.socket.of("StopTransaction")).toHaveLength(6);
    expect(station.discarded).toEqual([]);
  });

  it("an answered message and a Heartbeat are not sent again", () => {
    const station = setup();
    const { socket, handler } = station;
    stop(station);
    socket.callResult(socket.last().id, accepted());
    handler.publish({ kind: "heartbeat" });
    reconnect(station);
    expect(socket.written.map((w) => w.action)).toEqual([
      "StopTransaction",
      "Heartbeat",
    ]);
  });
});
