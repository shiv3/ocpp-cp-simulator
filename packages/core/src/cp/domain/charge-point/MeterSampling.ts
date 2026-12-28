import type { SimClock } from "../../shared/clock";
import type { StationTimers } from "../services/StationTimers";
import { LogType, type Logger } from "../../shared/Logger";
import type { Connector } from "../connector/Connector";
import { OcmfMeter } from "../connector/SignedMeterData";
import {
  buildSampledValues,
  type MeterSampleOverrides,
  type ReadingContext,
} from "../connector/MeterValueBuilder";
import { measurandEnumFor } from "../connector/measurandEnum";
import {
  TX_ENDED_SAMPLES_MAX,
  type TransactionUpdateOptions,
  type TxEndedSample,
  type TxEndedSampleKind,
} from "../connector/Transaction";
import { metersItsEvse } from "../topology/evseConnectors";
import type { Outbox } from "../transport/Outbox";
import { isOcpp2Version, isSoapVersion } from "../types/OcppVersion";
import type { ChargePoint } from "./ChargePoint";
import type { ConfigurationStore } from "./ConfigurationStore";
import type { MainMeter } from "./MainMeter";

const TX_ENDED_KIND: Record<
  "Transaction.Begin" | "Sample.Periodic" | "Sample.Clock",
  TxEndedSampleKind
> = {
  "Transaction.Begin": "begin",
  "Sample.Periodic": "periodic",
  "Sample.Clock": "clock",
};

/** E06.FR.13 / J02.FR.20: drop every other intermediate entry (the 2nd,
 *  4th, …), keeping the first (the `Transaction.Begin` sample) and the
 *  newest, so the history keeps its whole span at half the density. */
function thinIntermediates(history: TxEndedSample[]): TxEndedSample[] {
  const last = history.length - 1;
  return history.filter((_, i) => i === 0 || i === last || i % 2 === 0);
}

/** What the meter sampling needs from its charge point. Members read
 *  through functions are assigned after the sampling is constructed. */
export interface MeterSamplingHost {
  /** Public members go through it so spies on the charge point still see
   *  them. */
  readonly chargePoint: Pick<
    ChargePoint,
    | "getConnector"
    | "id"
    | "ocppVersion"
    | "recordTxEndedSample"
    | "stationStore"
    | "sendMeterValue"
    | "sendScheduledMeterValue"
    | "topology"
    | "txUpdatedMeterValues"
  >;
  readonly clock: () => SimClock;
  readonly timers: () => StationTimers;
  readonly configuration: () => ConfigurationStore;
  readonly connectors: () => Map<number, Connector>;
  readonly logger: () => Logger;
  /** Reassigned (tests set it): always read through the function. */
  readonly mainMeter: () => MainMeter | undefined;
  readonly outbox: () => Outbox;
}

/**
 * The samples a charge point takes on its own: the per-connector periodic
 * sampler (#839), the clock-aligned sample (#454) and the transaction-end
 * history (#607). Owns the sampler timers; the charge point keeps the
 * public methods as thin delegates.
 */
/** The kinds of the samplers' deadlines in the station's timers. */
const METER_SAMPLING = "meterSampling";
const TX_ENDED_SAMPLE = "txEndedSample";

export class MeterSampling {
  /**
   * #347: whether the meter-value scheduler's samples taken during an OCPP
   * 2.x transaction ride TransactionEvent(Updated, MeterValuePeriodic)
   * instead of MeterValues. On by default (#551); false restores the
   * standalone MeterValues. Ignored on 1.x. See {@link sendScheduledMeterValue}.
   */
  txUpdatedMeterValues = true;
  /**
   * Station-driven periodic samplers of the running transactions: the
   * deadline `meterSampling:<connectorId>` of the station's timers, and the
   * connector it samples (a connector replaced under the same id is not
   * sampled by the old one's deadline, #839).
   */
  private readonly periodic = new Map<number, Connector>();
  /**
   * #1046: 2.x `SampledDataCtrlr.TxEndedInterval` samplers, one per running
   * transaction, independent of the meter-value tick: the deadline
   * `txEndedSample:<connectorId>`, with the grid it is on.
   */
  private readonly txEnded = new Map<
    number,
    { connector: Connector; anchor: number; due: number; intervalMs: number }
  >();

  /** #315: one simulated signing meter per connector, made on first use. */
  private readonly _signedMeters = new Map<number, OcmfMeter>();

  private registered = false;

  constructor(private readonly host: MeterSamplingHost) {}

  /** The charge point builds its timers after its collaborators, so the
   *  handlers are registered on first use. */
  private ensureRegistered(): void {
    if (this.registered) return;
    this.registered = true;
    const timers = this.host.timers();
    timers.register(METER_SAMPLING, (key) => this.onPeriodicDue(Number(key)));
    timers.register(TX_ENDED_SAMPLE, (key) => this.onTxEndedDue(Number(key)));
  }

  /** The names of the periodic samplers armed now. */
  armedSamplers(): Set<string> {
    return new Set(
      this.host
        .timers()
        .armed()
        .filter((name) => name.startsWith(`${METER_SAMPLING}:`)),
    );
  }

  /**
   * The connector's simulated OCMF signing meter while `SampledDataSignReadings`
   * is true, else `null` (#315). The ephemeral key is made on first use, held
   * in memory only, and published read-only as `MeterPublicKey<connectorId>`
   * so a CSMS can validate against it (2.x stations also send it in every
   * `signedMeterValue`).
   */
  signedMeterFor(connectorId: number): OcmfMeter | null {
    if (!this.host.configuration().signReadings()) return null;
    let meter = this._signedMeters.get(connectorId);
    if (!meter) {
      meter = new OcmfMeter({
        meterSerial: `${this.host.chargePoint.id}-${connectorId}`,
        gatewayId: "ocpp-cp-simulator",
        gatewaySerial: this.host.chargePoint.id,
      });
      this._signedMeters.set(connectorId, meter);
      this.host
        .configuration()
        .defineRuntimeKey(`MeterPublicKey${connectorId}`, meter.publicKeyHex);
    }
    return meter;
  }

  setMeterValue(connectorId: number, value: number): void {
    const connector = this.host.chargePoint.getConnector(connectorId);
    if (!connector) {
      this.host
        .logger()
        .error(`Connector ${connectorId} not found`, LogType.METER_VALUE);
      return;
    }
    connector.meterValue = value;
  }

  sendMeterValue(
    connectorId: number,
    context?: ReadingContext,
    overrides?: MeterSampleOverrides,
  ): void {
    if (connectorId === 0 && this.host.mainMeter()) {
      this.host.outbox().publish({
        kind: "meterValues",
        transactionId: undefined,
        connectorId: 0,
        context,
        overrides,
      });
      return;
    }
    const connector = this.host.chargePoint.getConnector(connectorId);
    if (!connector) {
      this.host
        .logger()
        .error(`Connector ${connectorId} not found`, LogType.METER_VALUE);
      return;
    }
    this.host.outbox().publish({
      kind: "meterValues",
      transactionId: connector.transaction?.id ?? undefined,
      connectorId,
      context,
      overrides,
    });
  }

  /**
   * One clock-aligned sample per connector for `boundaryMs` (#454), carrying
   * `MeterValuesAlignedData` with `Sample.Clock` and the boundary instant.
   * OCPP 2.x puts a sample for an EVSE with a live transaction into
   * TransactionEvent(Updated, MeterValueClock) — never the MeterValuePeriodic
   * trigger of #347 — and every other sample into MeterValues. On 1.x a live
   * transaction's id rides along once the CSMS has assigned one.
   */
  emitClockAlignedSamples(boundaryMs: number): void {
    // The transaction-end history (`StopTxnAlignedData`, 1.6 §3.16.2) is not
    // sampled here: it has a scheduler of its own, `_txEndedAligned`, that
    // keeps running offline and before a boot is accepted (#1048), while this
    // sender runs only online and Accepted.
    // Empty by default; the interval change already logged that it is.
    const measurands = this.host.configuration().meterValuesAlignedData();
    if (measurands.length === 0) return;
    const timestamp = new Date(boundaryMs);
    // 2.x AlignedDataCtrlr.SendDuringIdle is a station-level variable: while
    // any transaction runs, no clock-aligned values go out for any EVSE or the
    // main meter (J01.FR.20; J01.FR.19 is the per-EVSE form the variable does
    // not have here).
    if (
      isOcpp2Version(this.host.chargePoint.ocppVersion) &&
      this.host.configuration().alignedDataSendDuringIdle() &&
      [...this.host.connectors().values()].some((c) => c.hasRunningTransaction)
    ) {
      return;
    }
    this.host.connectors().forEach((connector) => {
      if (
        this.sendSampleInTransactionEvent(connector, {
          triggerReason: "MeterValueClock",
          context: "Sample.Clock",
          measurands,
          timestamp,
        })
      ) {
        return;
      }
      if (!metersItsEvse(this.host.chargePoint, connector.id)) return;
      // `0` until StartTransaction.conf assigns the id.
      const id = connector.transaction?.id;
      const transactionId =
        connector.hasRunningTransaction && id ? id : undefined;
      this.host.outbox().publish({
        kind: "meterValues",
        transactionId,
        connectorId: connector.id,
        context: "Sample.Clock",
        overrides: { measurands, timestamp },
      });
    });
    if (this.host.mainMeter()) {
      this.host.outbox().publish({
        kind: "meterValues",
        transactionId: undefined,
        connectorId: 0,
        context: "Sample.Clock",
        overrides: { measurands, timestamp },
      });
    }
  }

  /**
   * #607: append one formatted sample to the connector's transaction-end
   * history. Formatted now, from the point the sample set of this instant
   * reads, so a later configuration change cannot reformat it (#327 §3.3).
   */
  recordTxEndedSample(
    connector: Connector,
    measurands: string[],
    context: "Transaction.Begin" | "Sample.Periodic" | "Sample.Clock",
    timestamp: Date,
  ): void {
    const transaction = connector.transaction;
    if (!transaction || !connector.hasRunningTransaction) return;
    // SOAP's StopTransaction never carries the history (#846): keep none.
    if (isSoapVersion(this.host.chargePoint.ocppVersion)) return;
    // 2.x: the same MeasurandEnumType filter and unit multiplier as every
    // other sample of the dialect (#714, #826); a name outside the enum is
    // never recorded (B05.FR.07 rejects it in SetVariables, but a persisted
    // or scenario-set list may still carry one).
    const ocpp2 = isOcpp2Version(this.host.chargePoint.ocppVersion);
    const allowed = ocpp2
      ? measurandEnumFor(this.host.chargePoint.ocppVersion)
      : null;
    const kept = allowed
      ? measurands.filter((m) => allowed.has(m))
      : measurands;
    if (kept.length === 0) return;
    const sampledValue = buildSampledValues(connector, kept, context, {
      unitMultiplier: ocpp2,
      intervalStream:
        context === "Sample.Clock" ? "txEnded-aligned" : "txEnded-sampled",
    });
    if (sampledValue.length === 0) return;
    const history = transaction.txEndedSamples ?? [];
    const next = [
      ...(history.length >= TX_ENDED_SAMPLES_MAX
        ? thinIntermediates(history)
        : history),
      {
        timestamp: timestamp.toISOString(),
        sampledValue,
        kind: TX_ENDED_KIND[context],
      },
    ];
    connector.patchTransaction({ txEndedSamples: next });
    // A sample taken is a checkpoint, also when no frame carries it.
    this.host.chargePoint.stationStore.checkpoint();
  }

  /**
   * The scheduler-tick sample of the history (`StopTxnSampledData`), 1.x
   * only: 1.6 samples at every tick, the cadence of the MeterValues it
   * accompanies (1.6 §3.16.1). 2.x records from its own per-transaction
   * timer ({@link startTxEndedSampling}), not from the tick (#1046).
   */
  recordSampledTxEndedSample(connector: Connector): void {
    if (isOcpp2Version(this.host.chargePoint.ocppVersion)) return;
    const transaction = connector.transaction;
    if (!transaction || !connector.hasRunningTransaction) return;
    const measurands = this.host.configuration().stopTxnSampledData();
    if (measurands.length === 0) return;
    this.host.chargePoint.recordTxEndedSample(
      connector,
      measurands,
      "Sample.Periodic",
      new Date(this.host.clock().now()),
    );
  }

  /**
   * #1046: 2.x only. While a transaction runs and `SampledDataCtrlr.
   * TxEndedInterval` is above 0, one `Sample.Periodic` entry joins the
   * transaction-end history every interval (E06.FR.11, TC_J_10: equal
   * spacing), whatever the meter-value tick, `MeterValueSampleInterval` or
   * the meter strategy are. The grid is anchored at `anchorMs`, by default the
   * last periodic entry of the history (so it survives a restart) or the start
   * of the transaction; each entry carries its grid instant. Called again for
   * the same running transaction it keeps the timer and so the phase.
   */
  startTxEndedSampling(connector: Connector, anchorMs?: number): void {
    if (!isOcpp2Version(this.host.chargePoint.ocppVersion)) return;
    if (this.host.timers().isArmed(`${TX_ENDED_SAMPLE}:${connector.id}`)) {
      return;
    }
    const transaction = connector.transaction;
    if (!transaction || !connector.hasRunningTransaction) return;
    const intervalMs = this.host.configuration().txEndedInterval() * 1000;
    if (intervalMs <= 0) return;
    const anchor =
      anchorMs ??
      this.lastPeriodicTxEndedMs(transaction) ??
      transaction.startTime.getTime();
    this.ensureRegistered();
    this.txEnded.set(connector.id, {
      connector,
      anchor,
      due: anchor,
      intervalMs,
    });
    this.armTxEnded(connector.id);
  }

  /** Arm the next grid instant strictly after now (a restart or a late timer
   *  skips the instants it missed instead of back-filling them). */
  private armTxEnded(connectorId: number): void {
    const entry = this.txEnded.get(connectorId);
    if (!entry) return;
    const { intervalMs } = entry;
    const now = this.host.clock().now();
    const steps = Math.max(
      1,
      Math.floor((now - entry.anchor) / intervalMs) + 1,
    );
    entry.due = entry.anchor + steps * intervalMs;
    this.host
      .timers()
      .arm(`${TX_ENDED_SAMPLE}:${connectorId}`, entry.due - now);
  }

  private onTxEndedDue(connectorId: number): void {
    const entry = this.txEnded.get(connectorId);
    if (!entry) return;
    const { connector, due } = entry;
    // A connector removed or replaced, or a transaction that ended, while the
    // timer ran is not sampled any more.
    if (
      !connector.hasRunningTransaction ||
      this.host.connectors().get(connector.id) !== connector
    ) {
      this.stopTxEndedSampling(connector.id);
      return;
    }
    const measurands = this.host.configuration().stopTxnSampledData();
    if (measurands.length > 0) {
      this.host.chargePoint.recordTxEndedSample(
        connector,
        measurands,
        "Sample.Periodic",
        new Date(due),
      );
    }
    entry.anchor = due;
    this.armTxEnded(connectorId);
  }

  private lastPeriodicTxEndedMs(transaction: {
    txEndedSamples?: TxEndedSample[];
  }): number | undefined {
    const history = transaction.txEndedSamples ?? [];
    for (let i = history.length - 1; i >= 0; i--) {
      const e = history[i];
      if (
        e.kind
          ? e.kind === "periodic"
          : e.sampledValue[0]?.context === "Sample.Periodic"
      ) {
        return Date.parse(e.timestamp);
      }
    }
    return undefined;
  }

  /** #1046: a new `TxEndedInterval` starts the grid over, from now, on every
   *  running transaction; 0 leaves them without a timer. */
  rearmTxEndedSampling(): void {
    this.host.timers().cancelKind(TX_ENDED_SAMPLE);
    this.txEnded.clear();
    const now = this.host.clock().now();
    for (const connector of this.host.connectors().values()) {
      if (connector.hasRunningTransaction)
        this.startTxEndedSampling(connector, now);
    }
  }

  stopTxEndedSampling(connectorId: number): void {
    this.txEnded.delete(connectorId);
    this.host.timers().cancel(`${TX_ENDED_SAMPLE}:${connectorId}`);
  }

  /** Stops every sampler timer (terminal teardown). */
  stopAllSampling(): void {
    const timers = this.host.timers();
    timers.cancelKind(METER_SAMPLING);
    timers.cancelKind(TX_ENDED_SAMPLE);
    this.periodic.clear();
    this.txEnded.clear();
  }

  recordAlignedTxEndedSamples(measurands: string[], boundaryMs: number): void {
    if (measurands.length === 0) return;
    const timestamp = new Date(boundaryMs);
    this.host
      .connectors()
      .forEach((connector) =>
        this.host.chargePoint.recordTxEndedSample(
          connector,
          measurands,
          "Sample.Clock",
          timestamp,
        ),
      );
  }

  /**
   * #722, 1.6 errata 3.15 (Part 2 §4.7) and §3.16.1 / §9.1.19: while a
   * transaction runs and `MeterValueSampleInterval` > 0, a MeterValues.req
   * with the `MeterValuesSampledData` measurands goes out every interval,
   * whatever drives the register. The connector's configured meter strategy
   * (auto-meter curve, increment fallback) then only moves the register, so
   * there is one sample per tick, not two schedules.
   *
   * 2.x the same way: 2.0.1 E02.FR.10 and J02.FR.11 ask for a
   * TransactionEvent(Updated, MeterValuePeriodic) with the
   * `SampledDataCtrlr.TxUpdatedMeasurands` "at every
   * SampledDataCtrlr.TxUpdatedInterval" (the canonical key
   * `MeterValueSampleInterval`), and for none at 0. The tick goes through
   * {@link sendScheduledMeterValue}, so the `txUpdatedMeterValues` opt-out
   * (#551) still turns it into a MeterValues. Clock-aligned data keeps its
   * own timer and variables (#454).
   *
   * The interval is read when the sampler starts (the transaction's start,
   * or its restore after a restart) and again when a change of
   * `MeterValueSampleInterval` / `TxUpdatedInterval` re-arms the running
   * samplers (#839); at 0 none runs. Called again for the same running
   * transaction (the `transactionChange` that persists a `startCallError`
   * or an id), it keeps the timer and so the phase.
   */
  startPeriodicSampling(connector: Connector): void {
    if (this.host.timers().isArmed(`${METER_SAMPLING}:${connector.id}`)) return;
    connector.setStationOwnsMeterSampling(true);
    const seconds = this.host.configuration().meterValueSampleInterval();
    if (seconds <= 0) return;
    this.ensureRegistered();
    this.periodic.set(connector.id, connector);
    this.host
      .timers()
      .armEvery(`${METER_SAMPLING}:${connector.id}`, seconds * 1000);
  }

  private onPeriodicDue(connectorId: number): void {
    const connector = this.periodic.get(connectorId);
    if (!connector) return;
    // A connector removed (or replaced under the same id) while its timer
    // ran is not sampled any more (#839).
    if (
      !connector.hasRunningTransaction ||
      this.host.connectors().get(connectorId) !== connector
    ) {
      this.stopPeriodicSampling(connectorId);
      return;
    }
    // A transaction whose StartTransaction.req was answered with a
    // CALLERROR (#527) is sampled too (errata 3.15, §4.7: every interval,
    // SHALL): the MeterValues.req carries the id its StartTransaction got,
    // or -1 until it has one (errata 3.18, §4.8; #565).
    // Offline too: §3.7 "When offline, the Charge Point MUST queue any
    // transaction-related messages", periodic MeterValues included. The
    // outbox queues it (a MeterValues of a transaction) and replays it in
    // order after the reconnect.
    this.host.chargePoint.sendScheduledMeterValue(connectorId);
  }

  /** #839: a new `MeterValueSampleInterval` starts the cadence over on every
   *  running transaction; 0 leaves them without a sampler. */
  rearmPeriodicSampling(): void {
    this.host.timers().cancelKind(METER_SAMPLING);
    this.periodic.clear();
    for (const connector of this.host.connectors().values()) {
      if (connector.hasRunningTransaction)
        this.startPeriodicSampling(connector);
    }
  }

  stopPeriodicSampling(connectorId: number): void {
    this.periodic.delete(connectorId);
    this.host.timers().cancel(`${METER_SAMPLING}:${connectorId}`);
  }

  /**
   * One sample from the connector's meter-value scheduler (#347).
   *
   * With {@link txUpdatedMeterValues} on and an OCPP 2.x transaction
   * running, it rides TransactionEvent(Updated, MeterValuePeriodic) with
   * `MeterValuesSampledData` (2.0.1 `SampledDataCtrlr.TxUpdatedMeasurands`),
   * so the E13 transaction-message retries cover it. A sample with nothing
   * in it sends nothing, as MeterValues does. Otherwise — option off, no
   * transaction, or OCPP 1.x — it is the MeterValues of
   * {@link sendMeterValue}. Only the scheduler calls this: a MeterValues a
   * caller or a TriggerMessage asks for stays a MeterValues.
   */
  sendScheduledMeterValue(connectorId: number): void {
    const connector = this.host.chargePoint.getConnector(connectorId);
    if (connector) this.recordSampledTxEndedSample(connector);
    if (
      this.host.chargePoint.txUpdatedMeterValues &&
      connector &&
      this.sendSampleInTransactionEvent(connector, {
        triggerReason: "MeterValuePeriodic",
        context: "Sample.Periodic",
        skipWithoutMeterValue: true,
      })
    ) {
      return;
    }
    this.host.chargePoint.sendMeterValue(connectorId);
  }

  /**
   * The OCPP 2.x routing shared by the clock-aligned (#454) and scheduled
   * (#347) samples: with a transaction running on the connector, the sample
   * rides TransactionEvent(Updated) and this returns true. Otherwise it
   * sends nothing and returns false, leaving the caller to send its own
   * MeterValues.
   */
  sendSampleInTransactionEvent(
    connector: Connector,
    sample: Omit<TransactionUpdateOptions, "meterValues">,
  ): boolean {
    if (
      !isOcpp2Version(this.host.chargePoint.ocppVersion) ||
      !connector.hasRunningTransaction
    ) {
      return false;
    }
    this.host.outbox().publish({
      kind: "transactionUpdate",
      connectorId: connector.id,
      options: {
        ...sample,
        meterValues: true,
      },
    });
    return true;
  }
}
