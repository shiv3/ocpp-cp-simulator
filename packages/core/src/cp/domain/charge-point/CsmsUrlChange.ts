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
  OCPP_VERSION_KEY,
  OCPP_VERSION_PENDING_KEY,
  ocppVersionRejection,
  PENDING_CSMS_URL_OVERRIDE,
  PENDING_OCPP_VERSION_OVERRIDE,
  sameEndpoint,
  type CsmsConnection,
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

const VERSION_KEY: StringConfigurationKey = {
  name: OCPP_VERSION_KEY,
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
    pending: CsmsConnection;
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
   * Publish `SimCsmsUrlChange`, `SimCsmsUrl`, `SimOcppVersion` and their
   * `*Pending` keys and answer writes of `SimCsmsUrl` / `SimOcppVersion`.
   * While the opt-in is off both are reported read-only and a write is
   * `Rejected`. Each write is staged on its own; the next reboot applies
   * whatever is pending together, keeping the active value of the other.
   */
  enable(host: CsmsUrlChangeHost): void {
    this._host = host;
    const configuration = this.station.configuration();
    configuration.defineKey({ key: OPT_IN_KEY, value: false });
    this.station.timers().register(DRAIN_TIMER, () => this.poll());
    configuration.defineKey({ key: URL_KEY, value: host.activeUrl() });
    configuration.defineLiveKey(
      CSMS_URL_PENDING_KEY,
      () => this.pendingUrl ?? "",
    );
    configuration.defineKey({ key: VERSION_KEY, value: host.activeVersion() });
    configuration.defineLiveKey(
      OCPP_VERSION_PENDING_KEY,
      () => this.pendingVersion ?? "",
    );
    for (const key of [CSMS_URL_KEY, OCPP_VERSION_KEY]) {
      configuration.changeInterceptors.setReadOnlyWhile(
        key,
        () => !this.enabled,
      );
    }
    configuration.changeInterceptors.set(CSMS_URL_KEY, (raw) =>
      this.stage(
        CSMS_URL_KEY,
        PENDING_CSMS_URL_OVERRIDE,
        raw,
        csmsUrlRejection(raw, host.activeUrl()),
        sameEndpoint(raw, host.activeUrl()),
      ),
    );
    configuration.changeInterceptors.set(OCPP_VERSION_KEY, (raw) =>
      this.stage(
        OCPP_VERSION_KEY,
        PENDING_OCPP_VERSION_OVERRIDE,
        raw,
        ocppVersionRejection(raw),
        raw === host.activeVersion(),
      ),
    );
  }

  /** A write of one of the keys (opt-in, validity, same as active). */
  private stage(
    key: string,
    override: string,
    raw: string,
    rejection: string | undefined,
    sameAsActive: boolean,
  ): "Accepted" | "Rejected" | "RebootRequired" {
    if (!this.enabled) return "Rejected";
    if (rejection !== undefined) {
      this.station
        .logger()
        .warn(
          `ChangeConfiguration ${key} refused: ${rejection}`,
          LogType.CONFIGURATION,
        );
      return "Rejected";
    }
    if (sameAsActive) {
      // Nothing to reboot for; cancels an earlier pending change (the last
      // write wins).
      this.store(override, "");
      return "Accepted";
    }
    this.store(override, raw);
    return "RebootRequired";
  }

  /** The endpoint URL the next reboot switches to, or null. */
  get pendingUrl(): string | null {
    return this.read(PENDING_CSMS_URL_OVERRIDE);
  }

  /** The OCPP version the next reboot switches to, or null. */
  get pendingVersion(): string | null {
    return this.read(PENDING_OCPP_VERSION_OVERRIDE);
  }

  /** The connection the next reboot switches to, or null when nothing is
   *  pending (or everything pending equals the active value). */
  private pendingTarget(host: CsmsUrlChangeHost): CsmsConnection | null {
    const url = this.pendingUrl;
    const version = this.pendingVersion;
    const target = {
      url: url ?? host.activeUrl(),
      ocppVersion: version ?? host.activeVersion(),
    };
    if (
      sameEndpoint(target.url, host.activeUrl()) &&
      target.ocppVersion === host.activeVersion()
    ) {
      return null;
    }
    return target;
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
    const host = this._host;
    if (host === null) return false;
    if (this.pendingUrl === null && this.pendingVersion === null) return false;
    const pending = this.enabled ? this.pendingTarget(host) : null;
    if (pending === null) {
      this.clearPending();
      return false;
    }
    if (this._drain !== null) return true;
    if (!this.station.outbox().hasUnsettledMessages()) {
      return this.applyNow(pending);
    }
    this._drain = {
      pending,
      deadline:
        this.station.clock().now() + csmsUrlChangeTimings.drainTimeoutMs,
      reboot,
    };
    this.station
      .logger()
      .info(
        `CSMS change to ${describe(pending)} waits for the outbox to drain`,
        LogType.CONFIGURATION,
      );
    this.station.timers().arm(DRAIN_TIMER, csmsUrlChangeTimings.pollMs);
    return true;
  }

  /** The drain timer fell due: apply, give up, or look again. */
  private poll(): void {
    const drain = this._drain;
    const host = this._host;
    if (drain === null) return;
    if (host === null) {
      this._drain = null;
      return;
    }
    if (!this.station.outbox().hasUnsettledMessages()) {
      this._drain = null;
      const latest = this.enabled ? this.pendingTarget(host) : null;
      if (latest !== null && this.applyNow(latest)) return;
      this.clearPending();
      drain.reboot();
      return;
    }
    if (this.station.clock().now() >= drain.deadline) {
      this._drain = null;
      this.station
        .logger()
        .warn(
          `CSMS change to ${describe(drain.pending)} cancelled: transaction messages were not settled within ${csmsUrlChangeTimings.drainTimeoutMs / 1000}s`,
          LogType.CONFIGURATION,
        );
      this.clearPending();
      drain.reboot();
      return;
    }
    this.station.timers().arm(DRAIN_TIMER, csmsUrlChangeTimings.pollMs);
  }

  private applyNow(target: CsmsConnection): boolean {
    // Cleared first: the rebuilt station must not apply it a second time.
    this.clearPending();
    return this._host?.applyAtReboot(target) ?? false;
  }

  private clearPending(): void {
    this.store(PENDING_CSMS_URL_OVERRIDE, "");
    this.store(PENDING_OCPP_VERSION_OVERRIDE, "");
  }

  /** null when nothing is stored ("" = nothing pending). */
  private read(override: string): string | null {
    const raw = this.station.configuration().storedOverride(override);
    return raw === null || raw === "" ? null : raw;
  }

  private store(override: string, value: string): void {
    this.station.configuration().storeOverride(override, value);
  }
}

function describe(target: CsmsConnection): string {
  return `${target.url} (${target.ocppVersion})`;
}
