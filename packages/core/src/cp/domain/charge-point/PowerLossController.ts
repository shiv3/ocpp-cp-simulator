import {
  armRestore,
  finishRecovery,
  loseNow,
  planRecovery,
  restoreNow,
  type PowerLossValue,
} from "../../../station-kernel/power";
import type { StationState } from "../services/StationState";
import type { StationTimers } from "../services/StationTimers";
import { LogType, type Logger } from "../../shared/Logger";
import type { EventEmitter } from "../../shared/EventEmitter";
import type { ChargingProfileStore } from "./ChargingProfileStore";
import type { Connector } from "../connector/Connector";
import type { ConnectorWrite } from "../connector/ConnectorRecord";
import type { TransactionStopTriggerReason } from "../connector/Transaction";
import { reportedChargingState } from "../connector/connectorFacts";
import type { Outbox } from "../transport/Outbox";
import type { ChargePointSocket } from "../transport/ChargePointSocket";
import { isOcpp2Version, OCPP_2_0_1, OCPP_2_1 } from "../types/OcppVersion";
import type { ChargePoint } from "./ChargePoint";
import type { ChargePointEvents } from "./ChargePointEvents";
import {
  PowerStateError,
  type PowerLossOptions,
  type PowerLossRecord,
  type PowerRecovery,
  type PowerRestoreOptions,
  type PowerRestoreResult,
} from "./ChargePointTypes";
import { cancelPendingStarts } from "./pendingStarts";

/** What the power loss controller needs from its charge point. */
export interface PowerLossHost {
  /** Public members go through it so spies on the charge point still see
   *  them. */
  readonly chargePoint: Pick<
    ChargePoint,
    | "clearChargingProfiles"
    | "connect"
    | "getConnector"
    | "isSoapChargePoint"
    | "restorePower"
    | "stopTransaction"
  >;
  readonly stationState: () => StationState;
  readonly stationProfiles: () => Pick<ChargingProfileStore, "policy">;
  readonly timers: () => StationTimers;
  readonly connectors: () => Map<number, Connector>;
  readonly events: () => EventEmitter<ChargePointEvents>;
  readonly logger: () => Logger;
  readonly nowDate: () => Date;
  readonly ocppVersion: () => string;
  readonly outbox: () => Outbox;
  /** Power returning is a start of the device (#734, A04.FR.01). */
  readonly markStartupEventPending: () => void;
  /** The charge point's close teardown (`teardownAfterClose`). */
  readonly teardownAfterClose: () => void;
  readonly webSocket: () => ChargePointSocket | null;
  /** A write to a connector's engine record. */
  readonly writeConnector: (connectorId: number, write: ConnectorWrite) => void;
}

/**
 * Power loss and restore (#455) with the recovery of the interrupted
 * transactions. Owns the loss record, the pending recovery and the timed
 * restore; the charge point keeps the public methods as thin delegates and
 * asks `poweredOff` wherever it must not act without power.
 */
/** The deadline of a timed power restore in the station's timers. */
const POWER_RESTORE = "powerRestore";

export class PowerLossController {
  private _restoreRegistered = false;

  constructor(private readonly host: PowerLossHost) {}

  /** Drop the timed restore (dispose). */
  clearRestoreTimer(): void {
    this.host.timers().cancel(POWER_RESTORE);
  }

  /** The `power` slice of the station document; this class keeps no copy. */
  private get power() {
    return this.host.stationState().get("power");
  }

  /** Whether the station is without power (#455). */
  get poweredOff(): boolean {
    return this.power?.loss !== undefined;
  }

  /**
   * Simulate a power loss (#455): the station disappears without a clean
   * stop. The socket closes at once, nothing is sent until
   * {@link restorePower}, and no transaction ends. What a real station keeps
   * in non-volatile storage stays: the transactions (id, meter, tag) and the
   * queue of transaction messages that could not be delivered. A network
   * loss, an OCPP Reset and this are different events: a Reset ends the
   * transactions first (1.6 §5.14, 2.x B11/B12), a network loss keeps the
   * station running.
   */
  powerLoss(options: PowerLossOptions = {}): PowerLossRecord {
    if (this.host.chargePoint.isSoapChargePoint()) {
      throw new PowerStateError("unsupported_transport");
    }
    if (this.poweredOff) throw new PowerStateError("already_powered_off");
    cancelPendingStarts(
      this.host.connectors().values(),
      this.host.writeConnector,
    );
    const record: PowerLossRecord = {
      at: this.host.nowDate(),
      transactions: [...this.host.connectors().values()]
        .filter((connector) => connector.hasRunningTransaction)
        .map((connector) => ({
          connectorId: connector.id,
          transactionId: connector.transaction?.id ?? 0,
        })),
    };
    // Power was lost before it was restored: a recovery still waiting for a
    // boot is moot, the new loss defines it.
    const value: PowerLossValue = {
      at: record.at.getTime(),
      transactions: record.transactions,
    };
    this.host.stationState().apply("power", (current) => ({
      next: loseNow(current, value),
      result: undefined,
    }));
    this.host
      .logger()
      .warn(
        `Power loss: ${record.transactions.length} transaction(s) interrupted`,
        LogType.TRANSACTION,
      );
    this.host.events().emit("powerLost", {
      transactions: record.transactions.length,
    });
    this.host.webSocket()?.disconnect();
    this.host.teardownAfterClose();
    // A station without power re-sends no BootNotification: a retry still
    // waiting (Pending, Rejected) would fire into the loss and throw.
    this.host.timers().cancel("bootRetry");
    // Without power nothing is drawn, and what the station remembers is a
    // matter of its next boot: the station-wide profiles go, as they always did.
    this.host.chargePoint.clearChargingProfiles(0, {}, "ConnectionClosed");
    const { restoreAfterMs, ...restore } = options;
    if (restoreAfterMs !== undefined) {
      const timers = this.host.timers();
      if (!this._restoreRegistered) {
        // The charge point builds its timers after its collaborators.
        this._restoreRegistered = true;
        timers.register(POWER_RESTORE, () => {
          if (this.poweredOff) {
            this.host.chargePoint.restorePower(
              this.power?.restoreOptions ?? {},
            );
          }
        });
      }
      this.host.stationState().apply("power", (current) => ({
        next: armRestore(current, restore),
        result: undefined,
      }));
      timers.arm(POWER_RESTORE, restoreAfterMs);
    }
    return record;
  }

  /**
   * Power returns (#455). The station boots: BootNotification first (1.6
   * §4.2, 2.x B01.FR.03 "after a reboot (for instance due to ... power
   * outage)"), nothing else before it is Accepted, then the transaction
   * messages the outage left queued, then the recovery of the interrupted
   * transactions (see {@link PowerRestoreOptions}).
   */
  restorePower(options: PowerRestoreOptions = {}): PowerRestoreResult {
    const loss = this.power?.loss;
    if (!loss) throw new PowerStateError("not_powered_off");
    this.host.timers().cancel(POWER_RESTORE);
    const restoredAt = this.host.nowDate();
    const outageMs = Math.max(0, restoredAt.getTime() - loss.at);
    // Power returning is a start of the device: the Accepted boot that follows
    // reports StartupOfTheDevice again (#734, A04.FR.01).
    this.host.markStartupEventPending();
    // `smartCharging.profilesLostOn: boot`: power returning is a boot too.
    if (this.host.stationProfiles().policy?.profilesLostOn?.includes("boot")) {
      this.host.chargePoint.clearChargingProfiles(
        undefined,
        {},
        "StationReboot",
      );
    }
    const recovery = this.planPowerRecovery(loss, outageMs, options);
    this.host.stationState().apply("power", (current) => ({
      next: restoreNow(
        current,
        loss.transactions.length > 0
          ? {
              loss,
              options: { ...options, transactions: recovery },
              restoredAt: restoredAt.getTime(),
            }
          : null,
      ),
      result: undefined,
    }));
    this.host
      .logger()
      .info(
        `Power restored after ${Math.round(outageMs / 1000)}s`,
        LogType.TRANSACTION,
      );
    this.host.events().emit("powerRestored", {
      outageMs,
      recovery: loss.transactions.length > 0 ? recovery : "none",
      transactions: loss.transactions.length,
    });
    this.host.chargePoint.connect();
    return {
      outageMs,
      recovery: loss.transactions.length > 0 ? recovery : "none",
      transactions: loss.transactions.length,
    };
  }

  /** The recovery of the interrupted transactions (`planRecovery`). */
  private planPowerRecovery(
    loss: PowerLossValue,
    outageMs: number,
    options: PowerRestoreOptions,
  ): PowerRecovery {
    const version = this.host.ocppVersion();
    return planRecovery(loss, outageMs, options, {
      is201: version === OCPP_2_0_1,
      is21: version === OCPP_2_1,
    });
  }

  /** Connectors whose running transaction the pending recovery will end. */
  connectorsEndedByPowerRecovery(): ReadonlySet<number> {
    const pending = this.power?.recovery;
    const out = new Set<number>();
    if (!pending || pending.options.transactions !== "end") return out;
    for (const { connectorId } of pending.loss.transactions) {
      if (
        this.host.chargePoint.getConnector(connectorId)?.hasRunningTransaction
      ) {
        out.add(connectorId);
      }
    }
    return out;
  }

  /** Run the pending power-loss recovery; the boot is Accepted. */
  runPowerRecovery(): void {
    const pending = this.power?.recovery;
    if (!pending) return;
    this.host.stationState().apply("power", (current) => ({
      next: finishRecovery(current),
      result: undefined,
    }));
    const recovery = pending.options.transactions ?? "resume";
    const twoX = isOcpp2Version(this.host.ocppVersion());
    for (const { connectorId } of pending.loss.transactions) {
      const connector = this.host.chargePoint.getConnector(connectorId);
      if (!connector?.hasRunningTransaction) continue;
      if (recovery === "end") {
        // 1.6 reason `PowerLoss`; 2.x E17.FR.21 Ended + AbnormalCondition +
        // PowerLoss. Stamped with the loss, the moment the station recorded
        // the shutdown (E17.FR.02).
        this.host.chargePoint.stopTransaction(connector, "PowerLoss", {
          triggerReason: "AbnormalCondition",
          stoppedReason: "PowerLoss",
          stoppedAt: new Date(pending.loss.at),
        });
        continue;
      }
      if (!connector.isAutoMeterValueActive()) {
        connector.startConfiguredMeterValue();
      }
      if (this.host.ocppVersion() === OCPP_2_1) {
        // B13.FR.30, E17.FR.14: Updated + TxResumed with the charging state.
        this.host.outbox().publish({
          kind: "transactionUpdate",
          connectorId: connectorId,
          options: {
            // Not in the 2.0.1 vocabulary the encoder is typed against; 2.1 only.
            triggerReason: "TxResumed" as TransactionStopTriggerReason,
            chargingState: reportedChargingState(connector.record),
          },
        });
      } else if (twoX) {
        this.host
          .logger()
          .info(
            `Transaction on connector ${connectorId} continues; OCPP 2.0.1 has no TxResumed trigger reason`,
            LogType.TRANSACTION,
          );
      }
    }
  }
}
