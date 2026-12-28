import { describe, expect, it } from "bun:test";
import type { StopTransactionRequest as StopTransactionRequestV16 } from "@open-ocpp-stack/ocpp-ts/model/v16";
import type { TransactionEventRequest as TransactionEventRequestV201 } from "@open-ocpp-stack/ocpp-ts/model/v201";
import { startMockCsms, type MockCsms, type OcppFrame } from "./mockCsms";
import {
  answerEverythingElse,
  bootedChargePoint,
  callOf,
  callsOf,
  stationFor,
} from "./stationHarness";
import type { ChargePoint } from "../../../domain/charge-point/ChargePoint";
import { MainMeter } from "../../../domain/charge-point/MainMeter";
import { TX_ENDED_SAMPLES_MAX } from "../../../domain/connector/Transaction";
import { payloadGuard } from "../../../shared/ocppPayloads";

const isValidTransactionEventRequestV201 = payloadGuard(
  "2.0.1",
  "TransactionEvent",
  "request",
);

/**
 * #607: transaction-end meter data. 1.6 §3.16.1 / §3.16.2 put the
 * `StopTxnSampledData` / `StopTxnAlignedData` samples in
 * StopTransaction.transactionData; 2.x puts `TxStartedMeasurands` in
 * TransactionEvent(Started) and the `TxEnded*` samples in
 * TransactionEvent(Ended). With the default settings nothing changes.
 */

const POWER = "Power.Active.Import";
const REGISTER = "Energy.Active.Import.Register";

const ended = (f: OcppFrame) =>
  callOf("TransactionEvent")(f) &&
  (f[3] as { eventType?: string }).eventType === "Ended";

/** Boot a 1.6 station, start a transaction and wait until it is Charging. */
async function charging16(csms: MockCsms, id: string): Promise<ChargePoint> {
  const cp = await bootedChargePoint(csms, id, "OCPP-1.6J");
  cp.configuration.applyChange("AuthorizeBeforeLocalStart", "false");
  return cp;
}

async function startAndCharge16(csms: MockCsms, cp: ChargePoint) {
  cp.startTransaction("TAG-607", 1);
  const start = await csms.waitForCall("StartTransaction");
  csms.replyCallResult(start.messageId, {
    transactionId: 607,
    idTagInfo: { status: "Accepted" },
  });
  await csms.waitForFrame(
    (f) =>
      callOf("StatusNotification")(f) &&
      (f[3] as { status?: string }).status === "Charging",
  );
}

const stopTx16 = (csms: MockCsms) =>
  callsOf(csms, "StopTransaction")[0][3] as StopTransactionRequestV16;

describe("OCPP 1.6 transaction-end meter data (#607)", () => {
  it("default settings: StopTransaction carries no transactionData", async () => {
    const csms = startMockCsms();
    const stop = answerEverythingElse(csms, ["StartTransaction"]);
    try {
      const cp = await charging16(csms, "CP607-default");
      await startAndCharge16(csms, cp);
      cp.sendScheduledMeterValue(1);
      cp.stopTransaction(1);
      await csms.waitForCall("StopTransaction");
      expect(stopTx16(csms).transactionData).toBeUndefined();
      expect(cp.getConnector(1)?.transaction?.txEndedSamples).toBeUndefined();
      cp.disconnect();
    } finally {
      stop();
      await csms.stop();
    }
  });

  it("StopTxnSampledData: Begin, tick and End samples, End power read at the stop instant", async () => {
    const csms = startMockCsms();
    const stop = answerEverythingElse(csms, ["StartTransaction"]);
    try {
      const cp = await charging16(csms, "CP607-sampled");
      cp.configuration.applyChange(
        "StopTxnSampledData",
        `${REGISTER},${POWER}`,
      );
      await startAndCharge16(csms, cp);
      cp.setMeterValue(1, 2500);
      cp.sendScheduledMeterValue(1);
      cp.stopTransaction(1);
      await csms.waitForCall("StopTransaction");

      const data = stopTx16(csms).transactionData!;
      // The stored entry kind never reaches the wire.
      for (const d of data)
        expect(Object.keys(d).sort()).toEqual(["sampledValue", "timestamp"]);
      const contexts = data.map((d) => d.sampledValue[0].context);
      expect(contexts).toEqual([
        "Transaction.Begin",
        "Sample.Periodic",
        "Transaction.End",
      ]);
      const power = (i: number) =>
        data[i].sampledValue.find((s) => s.measurand === POWER)!.value;
      // The Begin sample precedes Charging: nothing flows yet.
      expect(power(0)).toBe("0");
      // The stop falls on the tick: End describes the same instant as the
      // periodic sample, not the Finishing connector (power 0).
      expect(Number(power(1))).toBeGreaterThan(0);
      expect(power(2)).toBe(power(1));
      expect(
        data[2].sampledValue.find((s) => s.measurand === REGISTER)!.value,
      ).toBe("2500");
      expect(stopTx16(csms).meterStop).toBe(2500);
      cp.disconnect();
    } finally {
      stop();
      await csms.stop();
    }
  });

  // #846: transactionData is spelled for the OCPP-J 1.6 wire like MeterValues.
  it("Temperature in transactionData carries the errata spelling Celcius", async () => {
    const csms = startMockCsms();
    const stop = answerEverythingElse(csms, ["StartTransaction"]);
    try {
      const cp = await charging16(csms, "CP846-celcius");
      cp.configuration.applyChange(
        "StopTxnSampledData",
        `${REGISTER},Temperature`,
      );
      await startAndCharge16(csms, cp);
      cp.sendScheduledMeterValue(1);
      cp.stopTransaction(1);
      await csms.waitForCall("StopTransaction");

      const units = stopTx16(csms)
        .transactionData!.flatMap((d) => d.sampledValue)
        .filter((s) => s.measurand === "Temperature")
        .map((s) => s.unit);
      expect(units.length).toBeGreaterThan(0);
      expect(new Set(units)).toEqual(new Set(["Celcius"]));
      cp.disconnect();
    } finally {
      stop();
      await csms.stop();
    }
  });

  it("StopTxnAlignedData: one Sample.Clock entry per boundary, at the boundary instant", async () => {
    const csms = startMockCsms();
    const stop = answerEverythingElse(csms, ["StartTransaction"]);
    try {
      const cp = await charging16(csms, "CP607-aligned");
      cp.configuration.applyChange("StopTxnAlignedData", REGISTER);
      await startAndCharge16(csms, cp);
      const boundary = Date.UTC(2030, 0, 1, 0, 15, 0);
      // The history has its own scheduler (#1048); a boundary of it:
      (
        cp as unknown as {
          recordAlignedTxEndedSamples(m: string[], ms: number): void;
        }
      ).recordAlignedTxEndedSamples([REGISTER], boundary);
      cp.stopTransaction(1);
      await csms.waitForCall("StopTransaction");

      const data = stopTx16(csms).transactionData!;
      expect(data).toHaveLength(1);
      expect(data[0].timestamp).toBe(new Date(boundary).toISOString());
      expect(data[0].sampledValue[0]).toMatchObject({
        context: "Sample.Clock",
        measurand: REGISTER,
      });
      // MeterValuesAlignedData is empty: no MeterValues went out for it.
      expect(callsOf(csms, "MeterValues")).toHaveLength(0);
      cp.disconnect();
    } finally {
      stop();
      await csms.stop();
    }
  });

  it("the history is bounded by thinning intermediates, never Begin or the newest", async () => {
    const csms = startMockCsms();
    const stop = answerEverythingElse(csms, ["StartTransaction"]);
    try {
      const cp = await charging16(csms, "CP607-bound");
      cp.configuration.applyChange("StopTxnSampledData", REGISTER);
      cp.configuration.applyChange("StopTxnAlignedData", REGISTER);
      await startAndCharge16(csms, cp);
      const emit = (ms: number) =>
        (
          cp as unknown as {
            recordAlignedTxEndedSamples(m: string[], ms: number): void;
          }
        ).recordAlignedTxEndedSamples([REGISTER], ms);
      const at = (i: number) =>
        new Date(1_900_000_000_000 + i * 1000).toISOString();
      const count = TX_ENDED_SAMPLES_MAX + 5;
      for (let i = 0; i < count; i++) emit(1_900_000_000_000 + i * 1000);
      const history = cp.getConnector(1)!.transaction!.txEndedSamples!;
      expect(history.length).toBeLessThanOrEqual(TX_ENDED_SAMPLES_MAX);
      expect(history.length).toBeGreaterThan(TX_ENDED_SAMPLES_MAX / 2);
      // E06.FR.13 / J02.FR.20: intermediates go first (the 2nd, 4th, …
      // entry), so the Begin sample stays first and the newest stays last.
      expect(history[0].kind).toBe("begin");
      expect(history[0].sampledValue[0].context).toBe("Transaction.Begin");
      expect(history[1].timestamp).toBe(at(1));
      expect(history.at(-1)!.timestamp).toBe(at(count - 1));
      // The newest entry when the cap was reached survives the thinning.
      expect(
        history.some((e) => e.timestamp === at(TX_ENDED_SAMPLES_MAX - 2)),
      ).toBe(true);
      const times = history.map((e) => Date.parse(e.timestamp));
      expect(times).toEqual([...times].sort((a, b) => a - b));
      // It survives the persisted form (transaction_json).
      const again = JSON.parse(JSON.stringify(cp.getConnector(1)!.transaction));
      expect(again.txEndedSamples).toHaveLength(history.length);
      cp.disconnect();
    } finally {
      stop();
      await csms.stop();
    }
  });

  // #846, 1.6 §3.16.5: with both keys empty, no meter values go in
  // StopTransaction.req — judged at send time, so a history recorded before
  // both keys were emptied stays out too.
  it("both StopTxn keys emptied mid-transaction: transactionData is left out", async () => {
    const csms = startMockCsms();
    const stop = answerEverythingElse(csms, ["StartTransaction"]);
    try {
      const cp = await charging16(csms, "CP846-emptied");
      cp.configuration.applyChange("StopTxnSampledData", REGISTER);
      cp.configuration.applyChange("StopTxnAlignedData", REGISTER);
      await startAndCharge16(csms, cp);
      cp.sendScheduledMeterValue(1);
      (
        cp as unknown as { emitClockAlignedSamples(ms: number): void }
      ).emitClockAlignedSamples(Date.UTC(2030, 0, 1, 0, 15, 0));
      expect(
        cp.getConnector(1)!.transaction!.txEndedSamples!.length,
      ).toBeGreaterThan(0);
      cp.configuration.applyChange("StopTxnSampledData", "");
      cp.configuration.applyChange("StopTxnAlignedData", "");
      cp.stopTransaction(1);
      await csms.waitForCall("StopTransaction");
      expect(stopTx16(csms).transactionData).toBeUndefined();
      cp.disconnect();
    } finally {
      stop();
      await csms.stop();
    }
  });

  it("SOAP records no history: its StopTransaction never carries one", () => {
    const csms = startMockCsms();
    try {
      const cp = stationFor(csms, "CP846-soap", "OCPP-1.6S");
      cp.configuration.applyChange("StopTxnSampledData", REGISTER);
      const connector = cp.getConnector(1)!;
      connector.transaction = {
        id: 1,
        connectorId: 1,
        tagId: "TAG-846",
        meterStart: 0,
        meterStop: null,
        startTime: new Date(),
        stopTime: null,
        meterSent: false,
      };
      cp.recordTxEndedSample(
        connector,
        [REGISTER],
        "Sample.Periodic",
        new Date(),
      );
      expect(connector.transaction?.txEndedSamples).toBeUndefined();
    } finally {
      void csms.stop();
    }
  });
});

describe("OCPP 2.x transaction-end meter data (#607)", () => {
  async function start2(csms: MockCsms, id: string): Promise<ChargePoint> {
    const cp = await bootedChargePoint(csms, id, "OCPP-2.0.1");
    cp.configuration.applyChange("AuthorizeBeforeLocalStart", "false");
    return cp;
  }
  const events = (csms: MockCsms, type: string) =>
    csms.received
      .filter(
        (f) =>
          callOf("TransactionEvent")(f) &&
          (f[3] as { eventType?: string }).eventType === type,
      )
      .map((f) => f[3] as TransactionEventRequestV201);

  // #1047: the 2.x default of TxEndedMeasurands is the register; E06.FR.11
  // with TxEndedInterval = 0 puts the start and the end reading in Ended.
  it("default settings: Started carries the register, Ended its Begin and End readings", async () => {
    const csms = startMockCsms();
    const stop = answerEverythingElse(csms, []);
    try {
      const cp = await start2(csms, "CP607-v2-default");
      expect(cp.configuration.stopTxnSampledData()).toEqual([REGISTER]);
      cp.startTransaction("TAG-607", 1);
      await csms.waitForFrame((f) => callOf("TransactionEvent")(f));
      cp.sendScheduledMeterValue(1);
      cp.stopTransaction(1);
      await csms.waitForFrame(ended);
      const [start] = events(csms, "Started");
      const [end] = events(csms, "Ended");
      expect(isValidTransactionEventRequestV201(end)).toBe(true);
      expect(start.meterValue).toHaveLength(1);
      expect(start.meterValue![0].sampledValue).toHaveLength(1);
      expect(end.meterValue!.map((m) => m.sampledValue[0].context)).toEqual([
        "Transaction.Begin",
        "Transaction.End",
      ]);
      expect(
        end.meterValue!.every(
          (m) =>
            m.sampledValue.length === 1 &&
            (m.sampledValue[0].measurand ?? REGISTER) === REGISTER,
        ),
      ).toBe(true);
      cp.disconnect();
    } finally {
      stop();
      await csms.stop();
    }
  });

  it("TxEndedMeasurands emptied: Ended carries no sampled measurand and no meterValue (J-2.7.7, E06.FR.11)", async () => {
    const csms = startMockCsms();
    const stop = answerEverythingElse(csms, []);
    try {
      const cp = await start2(csms, "CP1047-empty");
      cp.configuration.applyChange("StopTxnSampledData", "");
      cp.startTransaction("TAG-607", 1);
      await csms.waitForFrame((f) => callOf("TransactionEvent")(f));
      cp.stopTransaction(1);
      await csms.waitForFrame(ended);
      const [end] = events(csms, "Ended");
      expect(isValidTransactionEventRequestV201(end)).toBe(true);
      expect(end.meterValue).toBeUndefined();
      cp.disconnect();
    } finally {
      stop();
      await csms.stop();
    }
  });

  it("TxEndedMeasurands without the register: Ended carries only the listed measurand (#1047)", async () => {
    const csms = startMockCsms();
    const stop = answerEverythingElse(csms, []);
    try {
      const cp = await start2(csms, "CP1047-power");
      cp.configuration.applyChange("StopTxnSampledData", POWER);
      cp.startTransaction("TAG-607", 1);
      await csms.waitForFrame((f) => callOf("TransactionEvent")(f));
      cp.stopTransaction(1);
      await csms.waitForFrame(ended);
      const [end] = events(csms, "Ended");
      expect(isValidTransactionEventRequestV201(end)).toBe(true);
      const measurands = end.meterValue!.flatMap((m) =>
        m.sampledValue.map((s) => s.measurand ?? REGISTER),
      );
      expect(measurands.length).toBeGreaterThan(0);
      expect(measurands.every((m) => m === POWER)).toBe(true);
      cp.disconnect();
    } finally {
      stop();
      await csms.stop();
    }
  });

  // TC_J_03: with the sampled list empty and only clock-aligned data
  // configured, every value of Ended is Sample.Clock.
  it("TxEndedMeasurands emptied, aligned history set: Ended holds Sample.Clock values only (TC_J_03)", async () => {
    const csms = startMockCsms();
    const stop = answerEverythingElse(csms, []);
    try {
      const cp = await start2(csms, "CP1047-aligned");
      cp.configuration.applyChange("StopTxnSampledData", "");
      cp.configuration.applyChange("StopTxnAlignedData", REGISTER);
      cp.startTransaction("TAG-607", 1);
      await csms.waitForFrame((f) => callOf("TransactionEvent")(f));
      cp.recordTxEndedSample(
        cp.getConnector(1)!,
        [REGISTER],
        "Sample.Clock",
        new Date(),
      );
      cp.stopTransaction(1);
      await csms.waitForFrame(ended);
      const [end] = events(csms, "Ended");
      expect(isValidTransactionEventRequestV201(end)).toBe(true);
      const contexts = end.meterValue!.flatMap((m) =>
        m.sampledValue.map((s) => s.context),
      );
      expect(contexts.length).toBeGreaterThan(0);
      expect(contexts.every((c) => c === "Sample.Clock")).toBe(true);
      cp.disconnect();
    } finally {
      stop();
      await csms.stop();
    }
  });

  it("TxStartedMeasurands / TxEndedMeasurands / TxEndedInterval", async () => {
    const csms = startMockCsms();
    const stop = answerEverythingElse(csms, []);
    try {
      const cp = await start2(csms, "CP607-v2-on");
      cp.configuration.applyChange(
        "TxStartedMeasurands",
        `${REGISTER},Voltage`,
      );
      cp.configuration.applyChange(
        "StopTxnSampledData",
        `${REGISTER},${POWER}`,
      );
      cp.configuration.applyChange("TxEndedInterval", "60");
      cp.startTransaction("TAG-607", 1);
      await csms.waitForFrame((f) => callOf("TransactionEvent")(f));
      // A tick before TxEndedInterval has passed records nothing.
      cp.sendScheduledMeterValue(1);
      // Only the reading taken at the start is in the history yet.
      expect(
        cp
          .getConnector(1)!
          .transaction!.txEndedSamples!.map((e) => e.sampledValue[0].context),
      ).toEqual(["Transaction.Begin"]);
      cp.stopTransaction(1);
      await csms.waitForFrame(ended);

      const [start] = events(csms, "Started");
      const startSamples = start.meterValue![0].sampledValue;
      expect(startSamples.map((s) => s.measurand ?? REGISTER)).toEqual([
        REGISTER,
        "Voltage",
      ]);
      expect(startSamples.every((s) => s.context === "Transaction.Begin")).toBe(
        true,
      );
      const [end] = events(csms, "Ended");
      expect(isValidTransactionEventRequestV201(end)).toBe(true);
      const last = end.meterValue!.at(-1)!.sampledValue;
      expect(last.map((s) => s.measurand ?? REGISTER)).toEqual([
        REGISTER,
        POWER,
      ]);
      expect(last.every((s) => s.context === "Transaction.End")).toBe(true);
      cp.disconnect();
    } finally {
      stop();
      await csms.stop();
    }
  });

  // #846: the TxEndedInterval spacing reads the entry kind, not the context
  // of the first value, which a `meter.sampledValues` override may change.
  it("the history timer records the context an override rewrites it to, and the tick adds nothing (#1046)", async () => {
    const csms = startMockCsms();
    const stop = answerEverythingElse(csms, []);
    try {
      const cp = await start2(csms, "CP846-v2-kind");
      cp.configuration.applyChange("StopTxnSampledData", POWER);
      cp.configuration.applyChange("TxEndedInterval", "1");
      const connector = cp.getConnector(1)!;
      connector.setMeterRealism({
        sampledValues: [{ measurand: POWER, set: { context: "Other" } }],
      });
      cp.startTransaction("TAG-846", 1);
      await csms.waitForFrame((f) => callOf("TransactionEvent")(f));
      // The history timer (#1046), not a meter tick, takes the sample; the
      // meter tick adds none on 2.x.
      await new Promise((resolve) => setTimeout(resolve, 1300));
      cp.sendScheduledMeterValue(1);
      const history = connector.transaction!.txEndedSamples!;
      expect(history.map((e) => e.kind)).toEqual(["begin", "periodic"]);
      expect(history[1].sampledValue[0].context).toBe("Other");
      cp.disconnect();
    } finally {
      stop();
      await csms.stop();
    }
  });

  it("aligned TxEnded samples ride Ended; SendDuringIdle silences MeterValues in a transaction", async () => {
    const csms = startMockCsms();
    const stop = answerEverythingElse(csms, []);
    try {
      const cp = await start2(csms, "CP607-v2-aligned");
      cp.configuration.applyChange("StopTxnAlignedData", REGISTER);
      cp.configuration.applyChange("MeterValuesAlignedData", REGISTER);
      cp.configuration.applyChange("AlignedDataSendDuringIdle", "true");
      cp.startTransaction("TAG-607", 1);
      await csms.waitForFrame((f) => callOf("TransactionEvent")(f));
      const emit = (
        cp as unknown as { emitClockAlignedSamples(ms: number): void }
      ).emitClockAlignedSamples.bind(cp);
      // Aligned history is the 2.x grid's job; the Interval grid sends
      // nothing for a connector in a transaction.
      emit(Date.UTC(2030, 0, 1, 0, 15));
      cp.stopTransaction(1);
      await csms.waitForFrame(ended);
      expect(
        events(csms, "Updated").filter(
          (u) => u.triggerReason === "MeterValueClock",
        ),
      ).toHaveLength(0);
      expect(callsOf(csms, "MeterValues")).toHaveLength(0);

      // Idle connector: the clock-aligned MeterValues go out as before.
      emit(Date.UTC(2030, 0, 1, 0, 30));
      await csms.waitForCall("MeterValues");
      cp.disconnect();
    } finally {
      stop();
      await csms.stop();
    }
  });

  it("SendDuringIdle is station-wide: a transaction on one EVSE silences every EVSE and the main meter (J01.FR.20)", async () => {
    const csms = startMockCsms();
    const stop = answerEverythingElse(csms, []);
    try {
      const cp = await bootedChargePoint(
        csms,
        "CP607-v2-idle-all",
        "OCPP-2.0.1",
        {
          connectors: 2,
        },
      );
      cp.configuration.applyChange("AuthorizeBeforeLocalStart", "false");
      cp.configuration.applyChange("MeterValuesAlignedData", REGISTER);
      cp.configuration.applyChange("AlignedDataSendDuringIdle", "true");
      (cp as unknown as { _mainMeter: MainMeter })._mainMeter = new MainMeter(
        {},
        () => cp.connectors,
        { now: () => Date.now() } as never,
      );
      cp.startTransaction("TAG-607", 1);
      await csms.waitForFrame((f) => callOf("TransactionEvent")(f));
      const emit = (
        cp as unknown as { emitClockAlignedSamples(ms: number): void }
      ).emitClockAlignedSamples.bind(cp);
      emit(Date.UTC(2030, 0, 1, 0, 15));
      await new Promise((resolve) => setTimeout(resolve, 300));
      // EVSE 2 is idle but the station has a transaction; so is the main meter.
      expect(callsOf(csms, "MeterValues")).toHaveLength(0);

      cp.stopTransaction(1);
      await csms.waitForFrame(ended);
      emit(Date.UTC(2030, 0, 1, 0, 30));
      await csms.waitForFrame(
        (f) =>
          callOf("MeterValues")(f) &&
          (f[3] as { evseId?: number }).evseId === 0,
      );
      // Idle again: both EVSEs and the main meter report.
      expect(callsOf(csms, "MeterValues").length).toBeGreaterThanOrEqual(3);
      cp.disconnect();
    } finally {
      stop();
      await csms.stop();
    }
  });

  it("TxEndedInterval = 0: Ended carries the start and the end reading (E06.FR.11)", async () => {
    const csms = startMockCsms();
    const stop = answerEverythingElse(csms, []);
    try {
      const cp = await start2(csms, "CP607-v2-begin-end");
      cp.configuration.applyChange(
        "StopTxnSampledData",
        `${REGISTER},${POWER}`,
      );
      cp.startTransaction("TAG-607", 1);
      await csms.waitForFrame((f) => callOf("TransactionEvent")(f));
      cp.stopTransaction(1);
      await csms.waitForFrame(ended);
      const [end] = events(csms, "Ended");
      expect(isValidTransactionEventRequestV201(end)).toBe(true);
      expect(end.meterValue!.map((m) => m.sampledValue[0].context)).toEqual([
        "Transaction.Begin",
        "Transaction.End",
      ]);
      cp.disconnect();
    } finally {
      stop();
      await csms.stop();
    }
  });

  it("a measurand outside MeasurandEnumType never reaches the history or Ended (#714)", async () => {
    const csms = startMockCsms();
    const stop = answerEverythingElse(csms, []);
    try {
      const cp = await start2(csms, "CP607-v2-enum");
      // A persisted or scenario-set list can still carry a 1.6 measurand.
      cp.configuration.applyChange(
        "StopTxnSampledData",
        `${REGISTER},Temperature`,
      );
      cp.startTransaction("TAG-607", 1);
      await csms.waitForFrame((f) => callOf("TransactionEvent")(f));
      cp.stopTransaction(1);
      await csms.waitForFrame(ended);
      const [end] = events(csms, "Ended");
      expect(isValidTransactionEventRequestV201(end)).toBe(true);
      expect(
        end.meterValue!.flatMap((m) => m.sampledValue.map((s) => s.measurand)),
      ).not.toContain("Temperature");
      cp.disconnect();
    } finally {
      stop();
      await csms.stop();
    }
  });

  it("history entries reach Ended in order, before the End reading", async () => {
    const csms = startMockCsms();
    const stop = answerEverythingElse(csms, []);
    try {
      const cp = await start2(csms, "CP607-v2-history");
      cp.configuration.applyChange("StopTxnSampledData", REGISTER);
      cp.configuration.applyChange("StopTxnAlignedData", REGISTER);
      cp.configuration.applyChange("TxEndedInterval", "1");
      cp.startTransaction("TAG-607", 1);
      await csms.waitForFrame((f) => callOf("TransactionEvent")(f));
      // One interval into the transaction the history timer has sampled once
      // (#1046); a meter tick adds no second entry.
      await new Promise((resolve) => setTimeout(resolve, 1300));
      cp.sendScheduledMeterValue(1);
      (
        cp as unknown as {
          recordAlignedTxEndedSamples(m: string[], ms: number): void;
        }
      ).recordAlignedTxEndedSamples([REGISTER], Date.now() + 1000);
      cp.stopTransaction(1);
      await csms.waitForFrame(ended);
      const [end] = events(csms, "Ended");
      expect(isValidTransactionEventRequestV201(end)).toBe(true);
      expect(end.meterValue!.map((m) => m.sampledValue[0].context)).toEqual([
        "Transaction.Begin",
        "Sample.Periodic",
        "Sample.Clock",
        "Transaction.End",
      ]);
      cp.disconnect();
    } finally {
      stop();
      await csms.stop();
    }
  });
});
