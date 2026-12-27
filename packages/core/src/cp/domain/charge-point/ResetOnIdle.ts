import { LogType, type Logger } from "../../shared/Logger";
import type { Connector } from "../connector/Connector";
import { connectorsOfEvse } from "../topology/evseConnectors";
import type { Outbox } from "../transport/Outbox";
import type { ConfigurationStore } from "./ConfigurationStore";
import type { ChargePointResetType } from "./ChargePointTypes";
import type { ChargePoint } from "./ChargePoint";
import type { IdentityRename } from "./IdentityRename";
import type { CsmsUrlChange } from "./CsmsUrlChange";
import type { ChargePointEngine } from "../engine/ChargePointEngine";
import type { StationTimers } from "../services/StationTimers";
import { lifecycleDelayMs } from "./lifecycleTimings";

const REBOOT_GAP_TIMER = "rebootGap";

/** What the pending-reset queue needs from its charge point. */
export interface ResetOnIdleHost {
  /** Public members go through it so spies on the charge point still see
   *  them. */
  readonly chargePoint: Pick<
    ChargePoint,
    | "boot"
    | "connectors"
    | "getConnector"
    | "id"
    | "poweredOff"
    | "isSoapChargePoint"
    | "reset"
    | "resetEvse"
    | "stopTransaction"
    | "topology"
  >;
  readonly connectors: () => Map<number, Connector>;
  readonly timers: () => StationTimers;
  readonly engine: () => ChargePointEngine;
  readonly configuration: () => ConfigurationStore;
  readonly logger: () => Logger;
  readonly ocppVersion: () => string;
  readonly outbox: () => Outbox;
  /** A station without power starts, stops and boots nothing (#798). */
  readonly assertPowered: () => void;
  /** #924: a reboot applies a pending identity. */
  readonly identityRename: () => IdentityRename;
  /** #569: a 1.6 Reset applies a pending `SimCsmsUrl`. */
  readonly csmsUrlChange: () => CsmsUrlChange;
  /** #1692: the connection was lost while a Hard reset waited: the station
   *  restarts with the next one. */
  readonly restartOnNextOpen: () => void;
  /** #734: reported once the station is back with an Accepted boot. */
  readonly markStartupEventPending: () => void;
}

/**
 * The Reset OnIdle requests answered `Scheduled` (#597): they wait here
 * until the last targeted transaction ends. The charge point keeps the
 * public methods as thin delegates.
 */
export class ResetOnIdle {
  private _pending: { evseId?: number }[] = [];
  /** #1153: the reboot of a reset waiting out its gap (timer `rebootGap`); a
   *  closure, so not state. The timer goes with the station. */
  private _rebootAfterGap: (() => void) | null = null;

  constructor(private readonly host: ResetOnIdleHost) {}

  applyRemoteReset(
    type: ChargePointResetType,
    source: Parameters<ChargePoint["applyRemoteReset"]>[1] = "ocpp-call",
  ): void {
    this.host.assertPowered();
    if (
      source === "ocpp15-soap" &&
      !this.host.chargePoint.isSoapChargePoint()
    ) {
      this.host
        .logger()
        .warn(
          "Ignoring SOAP Reset for a charge point that is not registered as a SOAP charge point",
          LogType.OCPP,
        );
      return;
    }
    const reason = type === "Hard" ? "HardReset" : "SoftReset";
    this.stopTransactions(reason);
    this.host
      .logger()
      .info(`Reset chargePoint: ${this.host.chargePoint.id}`, LogType.OCPP);
    if (
      this.host.ocppVersion() === "OCPP-1.6J" &&
      (this.host.configuration().getInteger("SecurityProfile") ?? 0) >= 1
    ) {
      // #734: reported once the station is back with an Accepted boot.
      this.host.outbox().publish({
        kind: "securityEventQueued",
        type: "ResetOrReboot",
        techInfo: reason,
      });
    }
    const reboot = (): void => {
      this.host.markStartupEventPending();
      if (type === "Hard") {
        this.hardReset();
      } else {
        this.host.chargePoint.boot("RemoteReset");
      }
    };
    // #924: a pending identity is applied instead of rebooting this instance.
    this.rebootAfterGap(() => {
      if (this.host.identityRename().applyPendingAtReboot(reboot)) return;
      // #569: so is a pending CSMS URL (a pending identity goes first; the URL
      // then waits for the next Reset).
      if (this.host.csmsUrlChange().applyPendingAtReboot(reboot)) return;
      reboot();
    });
  }

  private stopTransactions(reason: "HardReset" | "SoftReset"): void {
    for (const connector of this.host.chargePoint.connectors.values()) {
      if (connector.transaction) {
        this.host.chargePoint.stopTransaction(connector, reason);
      }
    }
  }

  /**
   * A Hard reset closes the connection. A transaction message on the wire
   * (the StopTransaction.req of the reset) gets its answer first, up to the
   * CALL timeout, or it would be sent again after the boot although the
   * CSMS has it (#1692). Those not sent yet go out after the boot.
   */
  private hardReset(): void {
    const waits = this.host.outbox().onTransactionCallSettled((how) => {
      if (this.host.chargePoint.poweredOff) return; // #798
      if (how === "closed") {
        this.host.restartOnNextOpen();
        return;
      }
      // One that started during the wait ends with the reset too.
      this.stopTransactions("HardReset");
      this.hardReset();
    });
    if (!waits) this.host.chargePoint.reset("RemoteReset");
  }

  /**
   * #1153: run a reset's reboot after the `rebootDelayMs` shutdown gap of
   * `default.lifecycle`. A gap of 0 (the default) runs it now, in the same
   * turn. A power loss during the gap cancels the reboot (#798); a later reset
   * replaces a reboot still waiting.
   */
  rebootAfterGap(reboot: () => void): void {
    const timers = this.host.timers();
    timers.cancel(REBOOT_GAP_TIMER);
    this._rebootAfterGap = null;
    const gapMs = lifecycleDelayMs(this.host.engine(), "rebootDelayMs");
    if (gapMs <= 0) {
      reboot();
      return;
    }
    this._rebootAfterGap = reboot;
    timers.register(REBOOT_GAP_TIMER, () => {
      const run = this._rebootAfterGap;
      this._rebootAfterGap = null;
      if (this.host.chargePoint.poweredOff) return;
      run?.();
    });
    timers.arm(REBOOT_GAP_TIMER, gapMs);
  }

  /**
   * #597: record a Reset OnIdle that was answered `Scheduled`. `evseId`
   * undefined targets every connector. It runs when the last targeted
   * transaction ends (see {@link runPendingResetOnIdle}).
   */
  scheduleResetOnIdle(evseId?: number): void {
    this._pending.push({ evseId });
    // The transaction can end after the handler decided to answer Scheduled
    // but before this callback runs. Recheck after enqueueing to avoid leaving
    // an already-runnable reset stranded until a later transaction ends.
    this.runPendingResetOnIdle();
  }

  /**
   * #597: drop every pending Reset OnIdle. An Immediate reset reboots the
   * station now, which already satisfies them; keeping them would boot
   * again on a later transaction end.
   */
  cancelPendingResetsOnIdle(evseId?: number): void {
    this._pending =
      evseId === undefined
        ? []
        : this._pending.filter((pending) => pending.evseId !== evseId);
  }

  /**
   * #597: boot again once a pending reset has no targeted connector left
   * with a transaction. Called when a transaction ends (the engine's default stop) and when a
   * connector is removed. Each pending
   * reset stays queued while its targets are still busy; the station
   * boots once if any of them became runnable.
   */
  runPendingResetOnIdle(): void {
    if (this._pending.length === 0) return;
    const isBusy = (pending: { evseId?: number }): boolean =>
      (pending.evseId === undefined
        ? [...this.host.connectors().values()]
        : connectorsOfEvse(this.host.chargePoint, pending.evseId)
      ).some((connector) => connector.hasRunningTransaction);
    const remaining = this._pending.filter(isBusy);
    if (remaining.length === this._pending.length) return;
    const runnable = this._pending.filter(
      (pending) => !remaining.includes(pending),
    );
    this._pending = remaining;
    // A station-wide reset reboots everything and subsumes EVSE resets.
    if (runnable.some((pending) => pending.evseId === undefined)) {
      const reboot = (): void => this.host.chargePoint.boot("ScheduledReset");
      this.rebootAfterGap(() => {
        if (this.host.identityRename().applyPendingAtReboot(reboot)) return;
        reboot();
      });
      return;
    }
    for (const evseId of new Set(runnable.map((pending) => pending.evseId))) {
      if (evseId !== undefined) this.host.chargePoint.resetEvse(evseId);
    }
  }
}
