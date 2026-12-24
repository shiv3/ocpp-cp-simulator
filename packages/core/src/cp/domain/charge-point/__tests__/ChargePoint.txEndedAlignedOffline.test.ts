import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChargePoint } from "../ChargePoint";
import type { Transaction } from "../../connector/Transaction";
import { makeChargePoint } from "./chargePointFixtures";

// #1048: the clock-aligned transaction-end history (1.6 §3.16.2
// `StopTxnAlignedData`, 2.x `AlignedDataCtrlr.TxEndedMeasurands`) keeps its
// grid while the station is offline or its boot is not accepted; only the
// live samples wait for a connection.

const START = Date.parse("2026-10-28T12:00:17Z");
const ENERGY = "Energy.Active.Import.Register";

const iso = (ms: number) => new Date(ms).toISOString();

function makeCp(version: string): ChargePoint {
  return makeChargePoint({
    id: "cp-aligned-offline",
    ocppVersion: version,
    database: null,
    connectorCount: 1,
  });
}

function spyOutbox(cp: ChargePoint) {
  const outbox = cp["_outbox"];
  // MeterValues no longer has its own outbox method: keep the swallowed
  // (nothing reaches the wire) meter reports visible as the same
  // (transactionId, connectorId, context, overrides) call tuples.
  const meterValue = vi.fn(
    (
      _transactionId: number | undefined,
      _connectorId: number,
      _context?: string,
      _overrides?: { timestamp?: string; measurands?: unknown },
    ): void => undefined,
  );
  const transactionUpdate = vi.fn(
    (_connectorId: number, _options: unknown): void => undefined,
  );
  const publish = outbox.publish.bind(outbox) as (event: unknown) => void;
  vi.spyOn(outbox, "publish").mockImplementation(((event: {
    kind: string;
    options?: unknown;
    transactionId?: number;
    connectorId?: number;
    context?: string;
    overrides?: { timestamp?: string; measurands?: unknown };
  }) => {
    if (event.kind === "transactionUpdate") {
      transactionUpdate(event.connectorId as number, event.options);
      return;
    }
    if (event.kind !== "meterValues") return publish(event);
    meterValue(
      event.transactionId,
      event.connectorId as number,
      event.context,
      event.overrides,
    );
  }) as never);
  return {
    meterValue,
    transactionUpdate,
  };
}

function bootAccepted(cp: ChargePoint): void {
  cp.onBootNotificationResult({
    status: "Accepted",
    interval: 0,
    currentTime: new Date().toISOString(),
  });
}

function startTransaction(cp: ChargePoint): void {
  cp.getConnector(1)!.beginTransaction({
    id: 7,
    connectorId: 1,
    tagId: "TAG",
    meterStart: 0,
    meterStop: null,
    startTime: new Date(START),
    stopTime: null,
    meterSent: false,
  } as Transaction);
}

const clockEntries = (cp: ChargePoint) =>
  (cp.getConnector(1)!.transaction?.txEndedSamples ?? [])
    .filter((e) => e.kind === "clock")
    .map((e) => e.timestamp);

function configure(cp: ChargePoint, version: "1.6" | "2.x"): void {
  // The 1.x periodic sampler is not the subject here.
  cp.configuration.applyChange("MeterValueSampleInterval", "0");
  cp.configuration.applyChange("StopTxnAlignedData", ENERGY);
  cp.configuration.applyChange("MeterValuesAlignedData", ENERGY);
  cp.configuration.applyChange("ClockAlignedDataInterval", "60");
  if (version === "2.x") {
    cp.configuration.applyChange("AlignedDataTxEndedInterval", "60");
  }
}

describe.each([
  ["OCPP-1.6J", "1.6"],
  ["OCPP-2.0.1", "2.x"],
] as const)("aligned tx-end history offline (%s, #1048)", (version, kind) => {
  beforeEach(() => {
    vi.useFakeTimers({ now: START });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const sends = (sent: ReturnType<typeof spyOutbox>) =>
    sent.meterValue.mock.calls.length +
    sent.transactionUpdate.mock.calls.length;

  it("an outage in the middle of a transaction keeps the history grid, and sends no live sample", () => {
    const cp = makeCp(version);
    const sent = spyOutbox(cp);
    configure(cp, kind);
    bootAccepted(cp);
    startTransaction(cp);
    vi.advanceTimersByTime(43_000); // 12:01:00, online
    expect(clockEntries(cp)).toEqual([iso(START + 43_000)]);
    expect(sends(sent)).toBe(1);

    cp.disconnect();
    vi.advanceTimersByTime(180_000); // 12:02, 12:03, 12:04 offline
    expect(clockEntries(cp)).toEqual([
      "2026-10-28T12:01:00.000Z",
      "2026-10-28T12:02:00.000Z",
      "2026-10-28T12:03:00.000Z",
      "2026-10-28T12:04:00.000Z",
    ]);
    expect(sends(sent)).toBe(1);

    // Back online: the history carries on without a repeat, the sender resumes.
    bootAccepted(cp);
    vi.advanceTimersByTime(60_000);
    expect(clockEntries(cp).slice(-2)).toEqual([
      "2026-10-28T12:04:00.000Z",
      "2026-10-28T12:05:00.000Z",
    ]);
    expect(sends(sent)).toBe(2);
    cp.dispose();
  });

  it("before the boot is accepted the history is recorded and nothing is sent", () => {
    const cp = makeCp(version);
    const sent = spyOutbox(cp);
    configure(cp, kind);
    startTransaction(cp);
    vi.advanceTimersByTime(130_000); // 12:01, 12:02 (12:02:27 now)
    expect(clockEntries(cp)).toEqual([
      "2026-10-28T12:01:00.000Z",
      "2026-10-28T12:02:00.000Z",
    ]);
    expect(sends(sent)).toBe(0);
    cp.dispose();
  });

  it("a rejected boot keeps the history too", () => {
    const cp = makeCp(version);
    const sent = spyOutbox(cp);
    configure(cp, kind);
    startTransaction(cp);
    cp.onBootNotificationResult({
      status: "Rejected",
      interval: 0,
      currentTime: new Date().toISOString(),
    });
    vi.advanceTimersByTime(70_000);
    expect(clockEntries(cp)).toHaveLength(1);
    expect(sends(sent)).toBe(0);
    cp.dispose();
  });
});
