import type { StationTimers } from "../services/StationTimers";
import type { OCPPStatus } from "../types/OcppTypes";

/** The kind of the held-status deadlines in the station's timers. */
const HELD_STATUS = "heldStatus";

/**
 * The status the CSMS has been told, per connector (0 = the station), beside
 * the one the connector shows. They differ while a change waits for OCPP 1.6
 * §9.1.20 MinimumStatusDuration, and after a change `statusTransitions:
 * enforce` kept off the wire (#618), which never gets here.
 *
 * With a duration a change is reported only once it has been stable that long;
 * a shorter one is omitted (§4.9 "MAY omit sending a StatusNotification.req if
 * it was active for less time"), and so is a change back to the status last
 * reported. 0 (default) and OCPP 2.x, which has no such variable, report at
 * once. A TriggerMessage answer does not come here.
 */
export class ReportedStatuses {
  /** The change that waits to be stable: the deadline
   *  `heldStatus:<connector>` of the station's timers, and what it sends. */
  private readonly waiting = new Map<
    number,
    { readonly status: OCPPStatus; readonly send: () => void }
  >();
  private registered = false;
  /** The status last reported per connector, while a duration is set. */
  private readonly last = new Map<number, OCPPStatus>();

  constructor(
    private readonly timers: () => StationTimers,
    private readonly minimumSeconds: () => number,
  ) {}

  /** The connector shows `status`; `send` tells the CSMS. */
  report(connectorId: number, status: OCPPStatus, send: () => void): void {
    const timers = this.timers();
    const name = `${HELD_STATUS}:${connectorId}`;
    const waited = timers.isArmed(name);
    timers.cancel(name);
    this.waiting.delete(connectorId);
    const seconds = this.minimumSeconds();
    if (seconds <= 0) {
      this.last.delete(connectorId);
      send();
      return;
    }
    if (waited && this.last.get(connectorId) === status) return;
    if (!this.registered) {
      // The charge point builds its timers after its collaborators.
      this.registered = true;
      timers.register(HELD_STATUS, (key) => this.sendWaiting(Number(key)));
    }
    this.waiting.set(connectorId, { status, send });
    timers.arm(name, seconds * 1000);
  }

  private sendWaiting(connectorId: number): void {
    const change = this.waiting.get(connectorId);
    if (!change) return;
    this.waiting.delete(connectorId);
    this.last.set(connectorId, change.status);
    change.send();
  }

  /**
   * The connection is gone (or the station disposed): a change that waits is
   * not sent later, and what was reported before no longer omits a report. The
   * boot or the resume after the reconnect reports the statuses anew.
   */
  clear(): void {
    this.timers().cancelKind(HELD_STATUS);
    this.waiting.clear();
    this.last.clear();
  }
}
