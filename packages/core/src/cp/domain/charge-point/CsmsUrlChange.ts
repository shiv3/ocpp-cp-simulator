import { LogType, type Logger } from "../../shared/Logger";
import type { SimClock } from "../../shared/clock";
import type { Outbox } from "../transport/Outbox";
import type { StationTimers } from "../services/StationTimers";
import type {
  BooleanConfigurationKey,
  StringConfigurationKey,
} from "./Configuration";
import type { ConfigurationStore } from "./ConfigurationStore";
import {
  CSMS_URL_CHANGE_KEY,
  CSMS_URL_KEY,
  CSMS_URL_PENDING_KEY,
  csmsUrlChangeTimings,
  csmsUrlRejection,
  PENDING_CSMS_URL_OVERRIDE,
  sameEndpoint,
  type CsmsUrlChangeHost,
} from "./csmsEndpoint";

/** What the CSMS URL change needs from its charge point. */
export interface CsmsUrlChangeStation {
  readonly clock: () => SimClock;
  readonly configuration: () => ConfigurationStore;
  readonly logger: () => Logger;
  readonly outbox: () => Outbox;
  readonly timers: () => StationTimers;
}

const DRAIN_TIMER = "csmsUrlDrain";

const OPT_IN_KEY: BooleanConfigurationKey = {
  name: CSMS_URL_CHANGE_KEY,
  required: false,
  readonly: true, // operator-only (ACCESS_KEY_NAMES)
  type: "boolean",
};

const URL_KEY: StringConfigurationKey = {
  name: CSMS_URL_KEY,
  required: false,
  readonly: false,
  type: "string",
};

/**
 * #569: moving an OCPP 1.6J charge point to another central system through
 * ChangeConfiguration `SimCsmsUrl`. Only a host that can rebuild the charge
 * point with another URL (the daemon registry) enables it; without one the
 * keys do not exist. A write is stored as pending and answered
 * `RebootRequired` (OCPP 1.6 §5.3); the next Reset switches.
 */
export class CsmsUrlChange {
  private _host: CsmsUrlChangeHost | null = null;
  /** A change waits for the outbox to drain; the timer `csmsUrlDrain` polls
   *  it. The reboot to continue with is a closure, so this is not state. */
  private _drain: {
    pending: string;
    deadline: number;
    reboot: () => void;
  } | null = null;

  constructor(private readonly station: CsmsUrlChangeStation) {}

  /** Whether the operator opted in (`SimCsmsUrlChange`). */
  get enabled(): boolean {
    return (
      this.station.configuration().getBoolean(CSMS_URL_CHANGE_KEY) ?? false
    );
  }

  /**
   * Publish `SimCsmsUrlChange`, `SimCsmsUrl` and `SimCsmsUrlPending` and
   * answer writes of `SimCsmsUrl`. While the opt-in is off `SimCsmsUrl` is
   * reported read-only and a write is `Rejected`.
   */
  enable(host: CsmsUrlChangeHost): void {
    this._host = host;
    const configuration = this.station.configuration();
    configuration.defineKey({ key: OPT_IN_KEY, value: false });
    configuration.defineKey({ key: URL_KEY, value: host.activeUrl() });
    this.station.timers().register(DRAIN_TIMER, () => this.poll());
    configuration.defineLiveKey(
      CSMS_URL_PENDING_KEY,
      () => this.pendingUrl ?? "",
    );
    configuration.changeInterceptors.setReadOnlyWhile(
      CSMS_URL_KEY,
      () => !this.enabled,
    );
    configuration.changeInterceptors.set(CSMS_URL_KEY, (raw) => {
      if (!this.enabled) return "Rejected";
      const active = host.activeUrl();
      const reason = csmsUrlRejection(raw, active);
      if (reason !== undefined) {
        this.station
          .logger()
          .warn(
            `ChangeConfiguration SimCsmsUrl refused: ${reason}`,
            LogType.CONFIGURATION,
          );
        return "Rejected";
      }
      if (sameEndpoint(raw, active)) {
        // Nothing to reboot for; cancels an earlier pending change (the
        // last write wins).
        this.storePending("");
        return "Accepted";
      }
      this.storePending(raw);
      return "RebootRequired";
    });
  }

  /** The endpoint URL the next reboot switches to, or null. */
  get pendingUrl(): string | null {
    const raw = this.station
      .configuration()
      .storedOverride(PENDING_CSMS_URL_OVERRIDE);
    return raw === null || raw === "" ? null : raw;
  }

  /**
   * Called where the station reboots (a 1.6 Reset). With a pending URL (and
   * the opt-in still on) the host rebuilds the charge point with it and this
   * returns true: the caller must not reboot this instance. The switch waits
   * until the transaction messages of the Reset are settled with the current
   * central system (polled every `csmsUrlChangeTimings.pollMs`); when they are
   * not within `drainTimeoutMs`, the change is dropped and `reboot` runs on
   * the current URL.
   */
  applyPendingAtReboot(reboot: () => void): boolean {
    const pending = this.pendingUrl;
    const host = this._host;
    if (pending === null || host === null) return false;
    if (!this.enabled || sameEndpoint(pending, host.activeUrl())) {
      this.storePending("");
      return false;
    }
    if (this._drain !== null) return true;
    const outbox = this.station.outbox();
    if (!outbox.hasUnsettledMessages()) return this.applyNow(pending);
    this._drain = {
      pending,
      deadline:
        this.station.clock().now() + csmsUrlChangeTimings.drainTimeoutMs,
      reboot,
    };
    this.station
      .logger()
      .info(
        `CSMS URL change to ${pending} waits for the outbox to drain`,
        LogType.CONFIGURATION,
      );
    this.station.timers().arm(DRAIN_TIMER, csmsUrlChangeTimings.pollMs);
    return true;
  }

  /** The drain timer fell due: apply, give up, or look again. */
  private poll(): void {
    const drain = this._drain;
    if (drain === null) return;
    if (this._host === null) {
      this._drain = null;
      return;
    }
    if (!this.station.outbox().hasUnsettledMessages()) {
      this._drain = null;
      const latest = this.pendingUrl;
      if (latest !== null && this.applyNow(latest)) return;
      drain.reboot();
      return;
    }
    if (this.station.clock().now() >= drain.deadline) {
      this._drain = null;
      this.station
        .logger()
        .warn(
          `CSMS URL change to ${drain.pending} cancelled: transaction messages were not settled within ${csmsUrlChangeTimings.drainTimeoutMs / 1000}s`,
          LogType.CONFIGURATION,
        );
      this.storePending("");
      drain.reboot();
      return;
    }
    this.station.timers().arm(DRAIN_TIMER, csmsUrlChangeTimings.pollMs);
  }

  private applyNow(pending: string): boolean {
    // Cleared first: the rebuilt station must not apply it a second time.
    this.storePending("");
    if (this._host?.applyAtReboot(pending)) return true;
    return false;
  }

  /** "" = nothing pending. */
  private storePending(url: string): void {
    this.station.configuration().storeOverride(PENDING_CSMS_URL_OVERRIDE, url);
  }
}
