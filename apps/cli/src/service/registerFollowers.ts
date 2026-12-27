import type { Connector } from "@ocpp-cp-simulator/core/cp/domain/connector/Connector";
import type { CLIEvent } from "./cliEvents";

/**
 * The `meter_value` and `connector_soc` events of a station. A connector that
 * charges changes its register every second, and as long as somebody hears each
 * change it has to compute that second when it passes; with no listener it
 * computes the seconds when their result is asked for. So the two events are
 * wired to the connectors only while a listener wants them.
 */
export class RegisterFollowers {
  private followers = 0;
  private readonly connectors = new Map<Connector, number>();
  private wired: Array<() => void> = [];

  /** Told when a register or SoC moved, by one change or by many. It does not
   *  follow them: a connector that charges computes no second for it. */
  onMoved: (() => void) | undefined;

  constructor(private readonly emit: (evt: CLIEvent) => void) {}

  /** Somebody wants every change from now on. Returns the way to stop. */
  follow(): () => void {
    if (++this.followers === 1) this.wire();
    let stopped = false;
    return () => {
      if (stopped) return;
      stopped = true;
      if (--this.followers === 0) this.unwire();
    };
  }

  /** Put `handler` among `handlers`. Without `registers` it gets the register
   *  changes only while somebody else follows them. Returns the way to take it
   *  out. */
  listen<H>(handlers: Set<H>, handler: H, registers: boolean): () => void {
    const unfollow = registers ? this.follow() : undefined;
    handlers.add(handler);
    return () => {
      handlers.delete(handler);
      unfollow?.();
    };
  }

  /** `connector` belongs to the station. Returns the way to take it out. */
  attach(connector: Connector, connectorId: number): () => void {
    this.connectors.set(connector, connectorId);
    const off = connector.events.on("energyMoved", () => this.onMoved?.());
    this.rewire();
    return () => {
      off();
      this.connectors.delete(connector);
      this.rewire();
    };
  }

  private rewire(): void {
    if (this.followers === 0) return;
    this.unwire();
    this.wire();
  }

  private wire(): void {
    for (const [connector, connectorId] of this.connectors) {
      this.wired.push(
        connector.events.on("meterValueChange", ({ meterValue }) =>
          this.emit({
            event: "meter_value",
            data: { connectorId, meterValue },
          }),
        ),
        connector.events.on("socChange", ({ soc }) =>
          this.emit({ event: "connector_soc", data: { connectorId, soc } }),
        ),
      );
    }
  }

  private unwire(): void {
    for (const off of this.wired) off();
    this.wired = [];
  }
}
