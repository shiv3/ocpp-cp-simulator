import type { StationTimers } from "../services/StationTimers";
import { LogType, type Logger } from "../../shared/Logger";
import type { EventEmitter } from "../../shared/EventEmitter";
import type { SimClock } from "../../shared/clock";
import type { MonitorEvaluation } from "../monitoring/MonitorEvaluation";
import type { Outbox } from "../transport/Outbox";
import {
  changeRegistration,
  registrationFacts,
  type RegistrationFacts,
} from "../../../station-kernel/registration";
import { StationState } from "../services/StationState";
import { OCPPStatus } from "../types/OcppTypes";
import type { BootReason } from "../types/OcppTypes";
import { bootNotificationFor } from "../modem/bootIdentifiers";
import { isOcpp2Version } from "../types/OcppVersion";
import type { BootNotification } from "../types/OcppTypes";
import type { CellularLinkController } from "./CellularLinkController";
import type { BootPolicy } from "./bootPolicy";
import type { ChargePoint } from "./ChargePoint";
import type { ConnectorStatusControl } from "./ConnectorStatusControl";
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
import type { Connector } from "../connector/Connector";
import type { ConnectorWrite } from "../connector/ConnectorRecord";
import { cancelPendingStarts } from "./pendingStarts";
import { lifecycleDelayMs, lifecycleFlag } from "./lifecycleTimings";

/** B02.FR.07 / B03.FR.05: the wait the station picks itself when a
 *  non-Accepted answer carries interval 0. */
const FALLBACK_RETRY_SECONDS = 60;

/** The boot facts the charge point shares with the boot lifecycle: they are
 *  also read and written by `boot()`, the socket open and the teardown, so
 *  the charge point keeps the fields and exposes them here. */
export interface BootState {
  bootAccepted: boolean;
  bootPending: boolean;
  bootReason: BootReason;
  bootedWith: string | null;
  bootSentFingerprint: string | null;
  bootUnanswered: boolean;
}

/** The window of {@link BootState} onto the `registration` slice of the
 *  station document; it keeps no copy. Nothing here is stored: a restarted
 *  station boots again, as before. */
export class BootStateStore implements BootState {
  constructor(private readonly station: StationState = new StationState()) {}

  private facts() {
    return registrationFacts(this.station.get("registration"));
  }

  private set(change: Partial<RegistrationFacts>): void {
    this.station.apply("registration", (current) => ({
      next: changeRegistration(current, change),
      result: undefined,
    }));
  }

  /** Whether the CSMS's latest BootNotification answer was `Accepted` and the
   *  connection has not closed since (#603). */
  get bootAccepted(): boolean {
    return this.facts().accepted;
  }
  set bootAccepted(value: boolean) {
    this.set({ accepted: value });
  }
  /** Whether the CSMS's latest BootNotification answer was `Pending`. */
  get bootPending(): boolean {
    return this.facts().pending;
  }
  set bootPending(value: boolean) {
    this.set({ pending: value });
  }
  /** Reason of the next BootNotification (2.x B01.FR.09); see
   *  {@link ChargePoint.boot}. */
  get bootReason(): BootReason {
    return this.facts().reason;
  }
  set bootReason(value: BootReason) {
    this.set({ reason: value });
  }
  /** #702: the payload of the last BootNotification the CSMS Accepted; null
   *  while the last one was Pending or Rejected, or none was sent. */
  get bootedWith(): string | null {
    return this.facts().bootedWith;
  }
  set bootedWith(value: string | null) {
    this.set({ bootedWith: value });
  }
  /** #702: the BootNotification payload last sent, as JSON. */
  get bootSentFingerprint(): string | null {
    return this.facts().sentFingerprint;
  }
  set bootSentFingerprint(value: string | null) {
    this.set({ sentFingerprint: value });
  }
  /** #702: a BootNotification was sent and not answered yet; a close in
   *  between loses it, so the next open sends one again. */
  get bootUnanswered(): boolean {
    return this.facts().unanswered;
  }
  set bootUnanswered(value: boolean) {
    this.set({ unanswered: value });
  }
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
    | "ocppIdentity"
    | "wsUrl"
    | "reservationManager"
    | "statusWhenFree"
    | "engine"
    | "startHeartbeat"
    | "status"
    | "stopHeartbeat"
    | "reportConnectorStatus"
    | "connectorWiring"
    | "updateConnectorStatus"
    | "faults"
  >;
  readonly state: BootState;
  readonly outage: () => OutageLifecycle;
  readonly statusControl: () => ConnectorStatusControl;
  /** A station without power starts, stops and boots nothing (#798). */
  readonly assertPowered: () => void;
  readonly clearOutage: () => void;
  readonly cellular: () => CellularLinkController;
  readonly clock: () => SimClock;
  readonly timers: () => StationTimers;
  readonly clockAligned: () => ClockAlignedMeterScheduler;
  readonly configuration: () => ConfigurationStore;
  readonly connectors: () => Map<number, Connector>;
  readonly events: () => EventEmitter<ChargePointEvents>;
  readonly logger: () => Logger;
  readonly monitorEvaluation: () => MonitorEvaluation | undefined;
  readonly ocppVersion: () => string;
  readonly outbox: () => Outbox;
  readonly power: () => PowerLossController;
  readonly reconnectPolicy: () => ReconnectPolicy;
  /** A write to a connector's engine record. */
  readonly writeConnector: (connectorId: number, write: ConnectorWrite) => void;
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
  /** The handler of the `bootRetry` deadline, the one automatic re-send armed
   *  by the last Rejected (or 2.x Pending) answer, is registered on first use
   *  (the charge point builds its timers after its collaborators). */
  private bootRetryRegistered = false;
  /** #734: the device has (re)started and has not reported it yet. */
  startupEventPending = true;
  /** A boot give-up waiting for its `bootNotificationResult` to be emitted. */
  private _bootGaveUp: number | null = null;

  /** The static boot data the station was built with; set by the charge
   *  point constructor. Replaced, never mutated, by `setFirmwareVersion`. */
  bootNotification!: BootNotification;

  constructor(private readonly host: BootLifecycleHost) {}

  /**
   * What the CSMS was told by a boot: the payload, and where and as whom (the
   * wire identity, `ocppIdentity`) it was sent. A reconnect that changes any of them boots
   * again (OCPP-J 1.6 §5.4: an element changed; another CSMS does not know the
   * station).
   */
  bootFingerprint(): string {
    const cp = this.host.chargePoint;
    return JSON.stringify([this.bootPayload(), cp.wsUrl, cp.ocppIdentity]);
  }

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

  /** `chargerCapabilities.boot`; absent, the boot follows every open at once. */
  bootPolicy: BootPolicy | undefined;
  private bootDelayRegistered = false;
  private bootDelayPending = false;

  /**
   * The automatic boot of a socket open, under `chargerCapabilities.boot`:
   * at once (default), after `delayMs`, or not at all until the CSMS triggers
   * it.
   */
  bootOnOpen(): void {
    const policy = this.bootPolicy;
    if (policy?.mode === "untilTrigger") {
      this.host
        .logger()
        .info(
          "No BootNotification until the CSMS triggers it (boot.mode)",
          LogType.OCPP,
        );
      return;
    }
    const delayMs = policy?.delayMs ?? 0;
    if (delayMs <= 0) {
      this.host.chargePoint.boot();
      return;
    }
    const timers = this.host.timers();
    if (!this.bootDelayRegistered) {
      this.bootDelayRegistered = true;
      timers.register("bootDelay", () => {
        this.bootDelayPending = false;
        if (!this.host.chargePoint.isOnline()) return;
        this.host.outage().bootOnNextOpen = false;
        this.host.chargePoint.boot();
      });
    }
    // A drop before the delay is over leaves the boot owed: the next open
    // sends it (after the delay again).
    this.host.outage().bootOnNextOpen = true;
    this.bootDelayPending = true;
    timers.arm("bootDelay", delayMs);
  }

  /**
   * Send BootNotification.req. `reason` (2.x B01.FR.09) is remembered until
   * the boot is Accepted, so the retry after a Rejected answer repeats it;
   * an Accepted boot falls back to PowerUp, the reason of a plain reconnect.
   */
  sendBootNotification(reason?: BootReason): void {
    this.host.assertPowered();
    // This boot supersedes an automatic re-send still waiting (#1390).
    this.host.timers().cancel("bootRetry");
    // A boot of any other cause (Reset, TriggerMessage) replaces the one the
    // delay still holds back: one BootNotification goes out.
    if (this.bootDelayPending) {
      this.bootDelayPending = false;
      this.host.timers().cancel("bootDelay");
      if (this.host.chargePoint.isOnline()) {
        this.host.outage().bootOnNextOpen = false;
      }
    }
    if (reason) this.host.state.bootReason = reason;
    // A boot with a reason of its own is a restart; one the CSMS triggered
    // only repeats the message.
    if (reason && reason !== "Triggered") {
      cancelPendingStarts(
        this.host.connectors().values(),
        this.host.writeConnector,
      );
    }
    this.reportResetOrReboot(reason);
    // A boot asked for while the socket is down (a Reset, a retry timer) is
    // lost on the wire: the next open must send it (#702).
    if (!this.host.chargePoint.isOnline())
      this.host.outage().bootOnNextOpen = true;
    this.host.state.bootUnanswered = true;
    this.host.statusControl().acknowledged.clear();
    this.host.state.bootSentFingerprint = this.bootFingerprint();
    // OCPP 1.6J §4.2: the CP MUST NOT send any other CALL message until
    // BootNotification has been Accepted. The connector-level
    // StatusNotification fan-out happens in BootNotificationResultHandler
    // after we get the Accepted response.
    this.host.outbox().publish({
      kind: "bootNotification",
      payload: this.bootPayload(),
      reason: this.host.state.bootReason,
    });
    this.host.chargePoint.error = "";
  }

  /**
   * OCPP 2.x: a reset the CSMS asked for (B11 RemoteReset, B12 a Reset
   * OnIdle that came due) is the critical security event ResetOrReboot
   * (Part 2 Appendices), queued and sent after the reboot's Accepted boot.
   * On security profile 0 nothing is reported, as on 1.6 (#734), where
   * `ResetOnIdle` raises it.
   */
  private reportResetOrReboot(reason?: BootReason): void {
    if (reason !== "RemoteReset" && reason !== "ScheduledReset") return;
    if (!isOcpp2Version(this.host.ocppVersion())) return;
    if ((this.host.configuration().getInteger("SecurityProfile") ?? 0) < 1) {
      return;
    }
    this.host.outbox().publish({
      kind: "securityEventQueued",
      type: "ResetOrReboot",
      techInfo: reason,
    });
  }

  /** Boot-notification gate accessors used by BootNotificationResultHandler. */
  markBootAccepted(): void {
    this.host.state.bootReason = "PowerUp";
    this.host.state.bootAccepted = true;
    this.host.outbox().setBootStatus({ status: "Accepted" });
    if (this.host.ocppVersion() === "OCPP-1.6J") {
      // #734 A04.FR.02: events raised while the station could not send them
      // (ResetOrReboot among them) go out first, with their own timestamps.
      this.host.outbox().publish({ kind: "queuedSecurityEventsReleased" });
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
            .publish({ kind: "securityEvent", type: "StartupOfTheDevice" });
        }
      }
    }
    // §4.7/§4.8/§4.10 + errata 3.18: flush queued transaction-related
    // messages now that the boot gate is open. Run via queueMicrotask so
    // any post-boot StatusNotification fan-out goes first.
    // #1153: `queueResumeDelayMs` of `default.lifecycle` (0 by default) holds
    // the flush back; a close or power loss in between leaves the queue for the
    // next Accepted boot.
    const resumeMs = lifecycleDelayMs(
      this.host.chargePoint.engine,
      "queueResumeDelayMs",
    );
    if (resumeMs > 0) {
      const timers = this.host.timers();
      timers.register("queueResume", () => {
        if (!this.host.state.bootAccepted) return;
        this.host.outbox().flushPendingQueue();
      });
      timers.arm("queueResume", resumeMs);
    } else {
      queueMicrotask(() => this.host.outbox().flushPendingQueue());
    }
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

  /**
   * 2.x: the BootNotification got no answer within `MessageTimeout`. With the
   * gate closed until the first answer (B01.FR.08) the station sends nothing
   * else, so it asks again after the fallback interval (the same wait as a
   * Rejected answer without an interval; `bootRetryLimit` caps the attempts).
   * A close of the socket is handled by `bootUnanswered` at the next open.
   */
  onBootAnswerLost(): void {
    if (!isOcpp2Version(this.host.ocppVersion())) return;
    if (!this.host.state.bootUnanswered) return;
    if (!this.host.chargePoint.isOnline()) return;
    this.armBootRetry(FALLBACK_RETRY_SECONDS);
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
      // Reported once `bootNotificationResult`, its cause, is out.
      this._bootGaveUp = this.bootRetries;
      return;
    }
    this.bootRetries++;
    // Re-send BootNotification.req once the interval elapses (§4.2).
    this.scheduleRetry(retryAfterSeconds * 1000);
  }

  private scheduleRetry(delayMs: number): void {
    const timers = this.host.timers();
    if (!this.bootRetryRegistered) {
      this.bootRetryRegistered = true;
      timers.register("bootRetry", () => this.host.chargePoint.boot());
    }
    timers.arm("bootRetry", delayMs);
  }

  /** The re-send a station of a snapshot waited for, at the time it was due. */
  resumeRetry(dueAt: number): void {
    this.scheduleRetry(Math.max(0, dueAt - this.host.clock().now()));
  }

  /** A connection opened while the station waits for that re-send: it is as
   *  silent as it was before, until then. */
  waitForRetry(): void {
    const retry = this.host.timers().snapshot().deadlines.bootRetry;
    this.host
      .outbox()
      .setBootStatus(
        this.host.state.bootPending || !retry
          ? { status: "Pending" }
          : { status: "Rejected", retryAfter: new Date(retry.dueAt) },
      );
  }

  /** `fingerprint`, taken elsewhere, as one told to the CSMS this station is
   *  configured for: a snapshot does not carry the address, so whoever goes on
   *  with its connection says that it is the same CSMS. */
  atThisCsms(fingerprint: string | null): string | null {
    if (fingerprint === null) return null;
    try {
      const [payload, , identity] = JSON.parse(fingerprint) as unknown[];
      return JSON.stringify([payload, this.host.chargePoint.wsUrl, identity]);
    } catch {
      return null;
    }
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
    this.host.timers().cancel("bootRetry");
    const status: RegistrationStatus =
      result.status === "Accepted" || result.status === "Pending"
        ? result.status
        : "Rejected";
    this.host.state.bootPending = status === "Pending";
    const interval =
      typeof result.interval === "number" && result.interval > 0
        ? result.interval
        : 0;
    switch (status) {
      case "Accepted":
        this.bootRetries = 0;
        this.host.logger().info("Boot notification accepted", LogType.OCPP);
        this.host.state.bootedWith = this.host.state.bootSentFingerprint;
        this.host.outage().keepReservations();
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
        // CSMS moves the station on (unless `retryBootAfterPending`). 2.x
        // B02.FR.07/08: BootNotification again after the interval, or after the Rejected fallback when 0.
        this.markBootPending(
          isOcpp2Version(this.host.ocppVersion()) ||
            lifecycleFlag(this.host.chargePoint.engine, "retryBootAfterPending")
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
    // A station set Inoperative as a whole stays so across the reboot (1.6
    // §4.9, §5.2, 2.0.1 G03.FR.08): it is Available only when its availability
    // says so.
    const stationStatus =
      this.host.chargePoint.connectorWiring.levels.stationWithdrawn(
        this.host.connectors().values(),
      )
        ? OCPPStatus.Unavailable
        : OCPPStatus.Available;
    this.host.chargePoint.updateConnectorStatus(0, stationStatus);
    // #455: a transaction the power-loss recovery is about to end was already
    // decided at the loss. Reporting its pre-loss status (Charging) after the
    // reboot would suggest energy flowed after the restart, so the recovery's
    // own Finishing / Available is the first thing the CSMS hears (#811).
    const ending = this.host.power().connectorsEndedByPowerRecovery();
    this.host.statusControl().writeBootStatuses(() => {
      this.host.chargePoint.connectors.forEach((connector) => {
        if (ending.has(connector.id)) return;
        // A boot does not repair the connector: its current state is Faulted
        // (1.6 §4.9, 2.x B01.FR.05).
        this.host.chargePoint.faults.restoreError(connector.id);
        if (this.host.chargePoint.faults.blocks(connector.id)) {
          if (connector.status === OCPPStatus.Faulted) {
            this.host.chargePoint.reportConnectorStatus(connector.id);
          } else {
            this.host.chargePoint.updateConnectorStatus(
              connector.id,
              OCPPStatus.Faulted,
            );
          }
          return;
        }
        // Reset to its free status only when this is a fresh post-boot state —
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
          // A reservation that came through the restart is Reserved again
          // (2.x B11.FR.05); a fault above came first and keeps its status.
          if (this.host.outage().holdsReservation(connector.id)) {
            this.host.chargePoint.updateConnectorStatus(
              connector.id,
              OCPPStatus.Reserved,
            );
            return;
          }
          // With a cable in it is not Available: Preparing (1.6 §4.9 A2, 2.x
          // Occupied), or still Reserved while a reservation holds it.
          const free = this.host.chargePoint.statusWhenFree(connector.id);
          const reserved =
            free !== OCPPStatus.Available &&
            connector.status === OCPPStatus.Reserved &&
            this.host.chargePoint.reservationManager.hasReservationOn(
              connector.id,
            );
          if (!reserved) {
            this.host.chargePoint.updateConnectorStatus(connector.id, free);
            return;
          }
        }
        this.host.chargePoint.reportConnectorStatus(connector.id);
      });
    });
    this.host.outage().endLapsedReservations();
    // The connector 0 write above already holds an Unavailable station; the
    // setter would also cascade it onto the connectors, which a connector named
    // Operative since must keep out of (1.6 §5.2).
    if (stationStatus === OCPPStatus.Available) {
      this.host.chargePoint.status = OCPPStatus.Available;
    }

    if (interval > 0) {
      // OCPP 1.6 §4.2: the station adjusts "the heartbeat interval", which is
      // the HeartbeatInterval key (§9.1.10), so GetConfiguration reports the
      // interval in use. A runtime value: the next boot answer sets it again,
      // and no stored override is written.
      if (this.host.ocppVersion().startsWith("OCPP-1.6")) {
        this.host
          .configuration()
          .setRuntimeValue("HeartbeatInterval", interval);
      }
      this.host.chargePoint.startHeartbeat(interval);
      this.host
        .logger()
        .info(
          `Periodic Heartbeat enabled at ${interval}s interval`,
          LogType.HEARTBEAT,
        );
    } else {
      // 2.x B01.FR.04 adjusts the heartbeat only for interval > 0 (#1424):
      // interval 0 keeps the configured HeartbeatInterval. 1.6 stops it.
      const configured = isOcpp2Version(this.host.ocppVersion())
        ? (this.host.configuration().getInteger("HeartbeatInterval") ?? 0)
        : 0;
      if (configured > 0) this.host.chargePoint.startHeartbeat(configured);
      else this.host.chargePoint.stopHeartbeat();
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
