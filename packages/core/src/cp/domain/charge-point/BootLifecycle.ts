import { LogType, type Logger } from "../../shared/Logger";
import type { EventEmitter } from "../../shared/EventEmitter";
import type { SimClock, TimerHandle } from "../../shared/clock";
import type { MonitorEvaluation } from "../monitoring/MonitorEvaluation";
import type { Outbox } from "../transport/Outbox";
import { OCPPStatus } from "../types/OcppTypes";
import type { BootReason } from "../types/OcppTypes";
import { bootNotificationFor } from "../modem/bootIdentifiers";
import { isOcpp2Version } from "../types/OcppVersion";
import type { BootNotification } from "../types/OcppTypes";
import type { CellularLinkController } from "./CellularLinkController";
import type { ChargePoint } from "./ChargePoint";
import type {
  BootNotificationResult,
  ChargePointEvents,
  RegistrationStatus,
} from "./ChargePointEvents";
import type { ClockAlignedMeterScheduler } from "./ClockAlignedMeterScheduler";
import type { ConfigurationStore } from "./ConfigurationStore";
import type { OutageLifecycle } from "./OutageLifecycle";
import type { PowerLossController } from "./PowerLossController";
import type { ReconnectPolicy } from "../../shared/ReconnectPolicy";

/** B02.FR.07 / B03.FR.05: the wait the station picks itself when a
 *  non-Accepted answer carries interval 0. */
const FALLBACK_RETRY_SECONDS = 60;

/** The boot facts the charge point shares with the boot lifecycle: they are
 *  also read and written by `boot()`, the socket open and the teardown, so
 *  the charge point keeps the fields and exposes them here. */
export interface BootState {
  bootAccepted: boolean;
  bootReason: BootReason;
  bootedWith: string | null;
  bootSentFingerprint: string | null;
  bootUnanswered: boolean;
}

/** The storage of {@link BootState}; the charge point holds one and hands it
 *  to the boot and outage lifecycles. */
export class BootStateStore implements BootState {
  /** Whether the CSMS's latest BootNotification answer was `Accepted` and the
   *  connection has not closed since (#603). */
  bootAccepted = false;
  /** Reason of the next BootNotification (2.x B01.FR.09); see
   *  {@link ChargePoint.boot}. */
  bootReason: BootReason = "PowerUp";
  /** #702: the payload of the last BootNotification the CSMS Accepted; null
   *  while the last one was Pending or Rejected, or none was sent. */
  bootedWith: string | null = null;
  /** #702: the BootNotification payload last sent, as JSON. */
  bootSentFingerprint: string | null = null;
  /** #702: a BootNotification was sent and not answered yet; a close in
   *  between loses it, so the next open sends one again. */
  bootUnanswered = false;
}

/** What the boot lifecycle needs from its charge point. */
export interface BootLifecycleHost {
  /** Public members go through it so spies on the charge point still see
   *  them. */
  readonly chargePoint: Pick<
    ChargePoint,
    | "boot"
    | "connectors"
    | "error"
    | "isOnline"
    | "engine"
    | "startHeartbeat"
    | "status"
    | "stopHeartbeat"
    | "updateConnectorStatus"
  >;
  readonly state: BootState;
  readonly outage: () => OutageLifecycle;
  /** A station without power starts, stops and boots nothing (#798). */
  readonly assertPowered: () => void;
  readonly clearOutage: () => void;
  readonly cellular: () => CellularLinkController;
  readonly clock: () => SimClock;
  readonly clockAligned: () => ClockAlignedMeterScheduler;
  readonly configuration: () => ConfigurationStore;
  readonly events: () => EventEmitter<ChargePointEvents>;
  readonly logger: () => Logger;
  readonly monitorEvaluation: () => MonitorEvaluation | undefined;
  readonly ocppVersion: () => string;
  readonly outbox: () => Outbox;
  readonly power: () => PowerLossController;
  readonly reconnectPolicy: () => ReconnectPolicy;
}

/**
 * The BootNotification gate: what each answer (Accepted, Pending, Rejected)
 * does, the retry budget (#609) and the effects of an Accepted boot. Owns
 * the retry counter and the pending startup event (#734); the charge point
 * keeps the public methods as thin delegates.
 */
export class BootLifecycle {
  /** #609: automatic BootNotification re-sends since the last Accepted. */
  bootRetries = 0;
  /** #734: the device has (re)started and has not reported it yet. */
  startupEventPending = true;
  /** A boot give-up waiting for its `bootNotificationResult` to be emitted. */
  private _bootGaveUp: number | null = null;
  /** The automatic re-send armed by the last Rejected (or 2.x Pending)
   *  answer; a newer answer replaces it. */
  private _retryTimer: TimerHandle | undefined;

  /** The static boot data the station was built with; set by the charge
   *  point constructor. Replaced, never mutated, by `setFirmwareVersion`. */
  bootNotification!: BootNotification;

  constructor(private readonly host: BootLifecycleHost) {}

  /**
   * The BootNotification as it would be sent now (#929): the static boot
   * data, with `iccid` / `imsi` taken from the installed SIM when a modem
   * model is configured. Read at the moment of every boot and of the 2.x
   * "did the boot data change" comparison on reconnect (#702); a SIM change
   * therefore shows up in the next real or triggered BootNotification and
   * never causes one by itself.
   */
  bootPayload(): BootNotification {
    return bootNotificationFor(
      this.bootNotification,
      this.host.cellular().modem,
    );
  }

  /**
   * The firmware the station runs from now on: the `firmwareVersion` of
   * every later BootNotification (OCPP 1.6 §4.2, 2.0.1 B01). Set by a
   * simulated firmware update that ended in Installed with `bumpVersion`
   * (OCPP 1.6 §5.19, 2.0.1 L01), before the reboot's BootNotification. Sends
   * nothing by itself; emits `firmwareVersionChanged` when the value changed,
   * so a host can persist it. The boot data object is replaced, never
   * mutated: it may be shared with the caller that built the station.
   */
  setFirmwareVersion(firmwareVersion: string): void {
    const previous = this.bootNotification.firmwareVersion;
    if (previous === firmwareVersion) return;
    this.bootNotification = { ...this.bootNotification, firmwareVersion };
    this.host
      .logger()
      .info(
        `Firmware version ${String(previous)} -> ${firmwareVersion}`,
        LogType.OCPP,
      );
    this.host.events().emit("firmwareVersionChanged", {
      firmwareVersion,
      ...(previous === undefined ? {} : { previous }),
    });
  }

  /**
   * Send BootNotification.req. `reason` (2.x B01.FR.09) is remembered until
   * the boot is Accepted, so the retry after a Rejected answer repeats it;
   * an Accepted boot falls back to PowerUp, the reason of a plain reconnect.
   */
  sendBootNotification(reason?: BootReason): void {
    this.host.assertPowered();
    // This boot supersedes an automatic re-send still waiting (#1390).
    this.clearBootRetry();
    if (reason) this.host.state.bootReason = reason;
    // A boot asked for while the socket is down (a Reset, a retry timer) is
    // lost on the wire: the next open must send it (#702).
    if (!this.host.chargePoint.isOnline())
      this.host.outage().bootOnNextOpen = true;
    this.host.state.bootUnanswered = true;
    this.host.outage().ackedStatus = new Map();
    this.host.state.bootSentFingerprint = JSON.stringify(this.bootPayload());
    // OCPP 1.6J §4.2: the CP MUST NOT send any other CALL message until
    // BootNotification has been Accepted. The connector-level
    // StatusNotification fan-out happens in BootNotificationResultHandler
    // after we get the Accepted response.
    this.host
      .outbox()
      .sendBootNotification(this.bootPayload(), this.host.state.bootReason);
    this.host.chargePoint.error = "";
  }

  /** Boot-notification gate accessors used by BootNotificationResultHandler. */
  markBootAccepted(): void {
    this.host.state.bootReason = "PowerUp";
    this.host.state.bootAccepted = true;
    this.host.outbox().setBootStatus({ status: "Accepted" });
    if (this.host.ocppVersion() === "OCPP-1.6J") {
      // #734 A04.FR.02: events raised while the station could not send them
      // (ResetOrReboot among them) go out first, with their own timestamps.
      this.host.outbox().flushQueuedSecurityEvents();
      // StartupOfTheDevice reports a start of the device: once per process
      // start, per reset and per power restore, not per reconnect or
      // triggered boot. It is
      // consumed by the first Accepted boot either way, so a later change of
      // the security profile does not report a startup that already passed.
      if (this.startupEventPending) {
        this.startupEventPending = false;
        if (
          (this.host.configuration().getInteger("SecurityProfile") ?? 0) >= 1
        ) {
          void this.host
            .outbox()
            .sendSecurityEventNotification("StartupOfTheDevice");
        }
      }
    }
    // §4.7/§4.8/§4.10 + errata 3.18: flush queued transaction-related
    // messages now that the boot gate is open. Run via queueMicrotask so
    // any post-boot StatusNotification fan-out goes first.
    queueMicrotask(() => this.host.outbox().flushPendingQueue());
    // After the post-boot status fan-out, and with the gate already open.
    queueMicrotask(() => this.host.chargePoint.engine.bootAccepted());
  }

  /**
   * `retryAfterSeconds` (2.x only, #1390): B02.FR.08 sends BootNotification
   * again once the interval has passed; 1.6 waits for the CSMS.
   */
  markBootPending(retryAfterSeconds?: number): void {
    this.host.state.bootAccepted = false;
    this.host.outbox().setBootStatus({ status: "Pending" });
    if (retryAfterSeconds !== undefined) this.armBootRetry(retryAfterSeconds);
  }

  markBootRejected(retryAfterSeconds: number): void {
    this.host.state.bootAccepted = false;
    this.host.outbox().setBootStatus({
      status: "Rejected",
      retryAfter: new Date(this.host.clock().now() + retryAfterSeconds * 1000),
    });
    this.armBootRetry(retryAfterSeconds);
  }

  private armBootRetry(retryAfterSeconds: number): void {
    // #609: `bootRetryLimit` caps the automatic re-sends (-1: no cap).
    const limit = this.host.reconnectPolicy().bootRetryLimit;
    if (limit >= 0 && this.bootRetries >= limit) {
      this.host
        .logger()
        .warn(
          `Giving up BootNotification after ${this.bootRetries} retr${this.bootRetries === 1 ? "y" : "ies"} (reconnect.bootRetryLimit=${limit})`,
          LogType.OCPP,
        );
      // Reported once `bootNotificationResult` (Rejected), its cause, is out.
      this._bootGaveUp = this.bootRetries;
      return;
    }
    this.bootRetries++;
    // Re-send BootNotification.req once the interval elapses (§4.2).
    this._retryTimer = this.host.clock().setTimeout(() => {
      this._retryTimer = undefined;
      this.host.chargePoint.boot();
    }, retryAfterSeconds * 1000);
  }

  /** A newer answer (or a triggered boot answered first) replaces the
   *  waiting re-send. */
  private clearBootRetry(): void {
    if (this._retryTimer === undefined) return;
    this.host.clock().clearTimeout(this._retryTimer);
    this._retryTimer = undefined;
  }

  /**
   * The single entry point for a processed BootNotification.conf, whatever
   * the OCPP version or transport. A status outside the three the spec
   * defines is treated as Rejected. The boot gate takes the new status first,
   * then `bootNotificationResult` is emitted, then the answer's own effects
   * run — so the event precedes every status change it causes (#395).
   */
  onBootNotificationResult(result: BootNotificationResult): void {
    this.host.state.bootUnanswered = false;
    this.clearBootRetry();
    const status: RegistrationStatus =
      result.status === "Accepted" || result.status === "Pending"
        ? result.status
        : "Rejected";
    const interval =
      typeof result.interval === "number" && result.interval > 0
        ? result.interval
        : 0;
    switch (status) {
      case "Accepted":
        this.bootRetries = 0;
        this.host.logger().info("Boot notification accepted", LogType.OCPP);
        this.host.state.bootedWith = this.host.state.bootSentFingerprint;
        this.host.clearOutage();
        this.markBootAccepted();
        break;
      case "Pending":
        this.host.state.bootedWith = null;
        this.host
          .logger()
          .warn(
            `BootNotification Pending — only CSMS-initiated traffic allowed${
              interval > 0 ? `, retry interval=${interval}s` : ""
            }`,
            LogType.OCPP,
          );
        // Stay quiet but keep the WebSocket open. 1.6: no retry timer, the
        // CSMS moves the station on. 2.x B02.FR.07/08: BootNotification
        // again after the interval, or after the Rejected fallback when 0.
        this.markBootPending(
          isOcpp2Version(this.host.ocppVersion())
            ? interval > 0
              ? interval
              : FALLBACK_RETRY_SECONDS
            : undefined,
        );
        break;
      case "Rejected": {
        this.host.state.bootedWith = null;
        const wait = interval > 0 ? interval : FALLBACK_RETRY_SECONDS;
        this.host
          .logger()
          .error(
            `BootNotification Rejected — silent for ${wait}s before retry`,
            LogType.OCPP,
          );
        this.markBootRejected(wait);
        break;
      }
    }
    // The CSMS's interval, not the 60s retry a Rejected with 0 falls back to.
    this.host.events().emit("bootNotificationResult", {
      status,
      interval,
      currentTime: result.currentTime,
    });
    if (this._bootGaveUp !== null) {
      const attempts = this._bootGaveUp;
      this._bootGaveUp = null;
      this.host
        .events()
        .emit("gaveUp", { target: "boot_notification", attempts });
    }
    if (status === "Accepted") {
      this.applyBootAccepted(interval);
    } else {
      this.host.chargePoint.stopHeartbeat();
      this.host.clockAligned().disable();
      // B02.FR.02: no NotifyEvent until the boot is Accepted.
      this.host.monitorEvaluation()?.setReporting(false);
    }
  }

  private applyBootAccepted(interval: number): void {
    // Send connector 0 (charge point level) status first
    this.host.chargePoint.updateConnectorStatus(0, OCPPStatus.Available);
    // #455: a transaction the power-loss recovery is about to end was already
    // decided at the loss. Reporting its pre-loss status (Charging) after the
    // reboot would suggest energy flowed after the restart, so the recovery's
    // own Finishing / Available is the first thing the CSMS hears (#811).
    const ending = this.host.power().connectorsEndedByPowerRecovery();
    this.host.chargePoint.connectors.forEach((connector) => {
      if (ending.has(connector.id)) return;
      // Reset to Available only when this is a fresh post-boot state —
      // i.e. autoReset is enabled AND no transaction is in flight. A
      // connector that was restored from `connector_runtime` with an
      // active transaction must keep its persisted status (typically
      // Preparing → Charging) so the CSMS-side view stays consistent
      // with the resumed transaction id; otherwise the CSMS sees us
      // bounce Charging → Available and the transaction is orphaned.
      // (See `restoreConnectorRuntimeFromDatabase` for the persisted
      // shape and `Connector.restoreRuntimeSnapshot` for how the
      // private fields are restored ahead of this StatusNotification.)
      if (
        connector.availability !== "Inoperative" &&
        connector.autoResetToAvailable &&
        !connector.hasRunningTransaction
      ) {
        this.host.chargePoint.updateConnectorStatus(
          connector.id,
          OCPPStatus.Available,
        );
        return;
      }
      this.host.chargePoint.updateConnectorStatus(
        connector.id,
        connector.status,
      );
    });
    this.host.chargePoint.status = OCPPStatus.Available;

    if (interval > 0) {
      this.host.chargePoint.startHeartbeat(interval);
      this.host
        .logger()
        .info(
          `Periodic Heartbeat enabled at ${interval}s interval`,
          LogType.HEARTBEAT,
        );
    } else {
      this.host.chargePoint.stopHeartbeat();
    }

    this.host.clockAligned().enable();
    // #455: after the status fan-out and the flush of the queue (both
    // already scheduled), so the recovery's messages come last.
    queueMicrotask(() => this.host.power().runPowerRecovery());
    // Re-checks the thresholds: what changed while Pending or offline, and
    // a restored trigger already back in range (N07.FR.14).
    this.host.monitorEvaluation()?.setReporting(true);
  }
}
