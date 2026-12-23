import { LogType, type Logger } from "../../shared/Logger";
import type { SimClock } from "../../shared/clock";
import type { Outbox } from "../transport/Outbox";
import type { ConfigurationStore } from "./ConfigurationStore";
import {
  readStoredOverride,
  writeStoredOverride,
} from "./configurationChangeInterceptors";
import {
  CHARGE_POINT_IDENTITY_KEY,
  chargePointIdentityRejection,
  identityRenameTimings,
  PENDING_IDENTITY_OVERRIDE,
  type IdentityRenameHost,
} from "./chargePointIdentity";

/** What the identity rename needs from its charge point. */
export interface IdentityRenameStation {
  /** The active identity. */
  readonly id: () => string;
  readonly clock: () => SimClock;
  readonly configuration: () => ConfigurationStore;
  readonly logger: () => Logger;
  readonly outbox: () => Outbox;
}

/**
 * #924: renaming a charge point through ChangeConfiguration
 * `ChargePointIdentity` (1.6) / SetVariables `SecurityCtrlr.Identity` (2.x).
 * The charge point keeps the public methods as thin delegates.
 */
export class IdentityRename {
  private _host: IdentityRenameHost | null = null;
  /** A rename waits for the outbox to drain. */
  private _waiting = false;

  constructor(private readonly station: IdentityRenameStation) {}

  /** The station is disposed: a waiting rename stops. */
  stop(): void {
    this._host = null;
  }

  /**
   * Let a host rename this charge point. An accepted value is only stored as
   * pending (persisted with the charge point's configuration rows) and the
   * write answers `RebootRequired`; the key keeps reporting the active
   * identity until the host applies it at a reboot. Without a host the key is
   * Rejected.
   */
  enable(host: IdentityRenameHost): void {
    this._host = host;
    const configuration = this.station.configuration();
    configuration.changeInterceptors.set(CHARGE_POINT_IDENTITY_KEY, (raw) => {
      const reason = chargePointIdentityRejection(raw);
      if (reason !== undefined) {
        this.station
          .logger()
          .warn(
            `ChangeConfiguration ChargePointIdentity refused: ${reason}`,
            LogType.CONFIGURATION,
          );
        return "Rejected";
      }
      if (raw === this.station.id()) {
        // Same as the active identity: nothing to reboot for, and it
        // cancels an earlier pending rename (the last write wins).
        this.storePending("");
        return "Accepted";
      }
      if (host.isTaken(raw)) {
        this.station
          .logger()
          .warn(
            `ChangeConfiguration ChargePointIdentity refused: ${raw} is already used by another charge point`,
            LogType.CONFIGURATION,
          );
        return "Rejected";
      }
      this.storePending(raw);
      return "RebootRequired";
    });
  }

  /** The identity accepted by ChangeConfiguration / SetVariables that the
   *  next reboot activates, or null. */
  get pendingIdentity(): string | null {
    const raw = readStoredOverride(
      this.station.configuration().overrides,
      PENDING_IDENTITY_OVERRIDE,
    );
    return raw === null || raw === "" ? null : raw;
  }

  /**
   * Called where the station reboots (Reset, 2.x immediate / scheduled
   * reset). When a pending identity exists the host rebuilds the charge
   * point under it and this returns true: the caller must not reboot this
   * instance. False when there is nothing pending or the host refused (for
   * example the id was taken since); the reboot then goes on as the old
   * identity.
   *
   * A transaction the reset just ended is not yet settled with the CSMS: its
   * StopTransaction.req / TransactionEvent(Ended) may be in flight or queued
   * offline, and the queue and the open session row move with the identity.
   * So the host is only called once the outbox has drained, polled every
   * {@link identityRenameTimings}. After {@link identityRenameTimings}
   * (the CSMS never answered, or the link is down) the rename is cancelled
   * and `reboot` runs as the current identity: the CSMS keeps the identity
   * that knows the transaction, and the next ChangeConfiguration can ask
   * again.
   */
  applyPendingAtReboot(reboot: () => void): boolean {
    const pending = this.pendingIdentity;
    const id = this.station.id();
    if (pending === null || this._host === null) return false;
    if (pending === id) return false;
    if (this._waiting) return true;
    const outbox = this.station.outbox();
    const clock = this.station.clock();
    if (!outbox.hasUnsettledMessages()) return this.applyNow(pending);
    this._waiting = true;
    const deadline = clock.now() + identityRenameTimings.drainTimeoutMs;
    this.station
      .logger()
      .info(
        `Identity change to ${pending} waits for the outbox to drain`,
        LogType.CONFIGURATION,
      );
    const poll = (): void => {
      if (this._host === null) {
        this._waiting = false;
        return; // The station was cleaned up meanwhile.
      }
      if (!outbox.hasUnsettledMessages()) {
        this._waiting = false;
        const latest = this.pendingIdentity;
        if (latest !== null && latest !== id && this.applyNow(latest)) return;
        reboot();
        return;
      }
      if (clock.now() >= deadline) {
        this._waiting = false;
        this.station
          .logger()
          .warn(
            `Identity change to ${pending} cancelled: transaction messages were not settled within ${identityRenameTimings.drainTimeoutMs / 1000}s; rebooting as ${id}`,
            LogType.CONFIGURATION,
          );
        this.clearPending();
        reboot();
        return;
      }
      clock.setTimeout(poll, identityRenameTimings.pollMs);
    };
    clock.setTimeout(poll, identityRenameTimings.pollMs);
    return true;
  }

  private applyNow(pending: string): boolean {
    if (this._host?.applyAtReboot(pending)) return true;
    // Refused (for example the id was taken meanwhile): the rename is dropped
    // and the reboot goes on as the current identity.
    this.clearPending();
    return false;
  }

  private clearPending(): void {
    this.storePending("");
  }

  /** "" = nothing pending. */
  private storePending(identity: string): void {
    writeStoredOverride(
      this.station.configuration().overrides,
      PENDING_IDENTITY_OVERRIDE,
      identity,
    );
  }
}
