import type { Connector } from "@ocpp-cp-simulator/core/cp/domain/connector/Connector";
import type { CLIEvent } from "./cliEvents";

/** The two events a charging connector has every second. */
export const REGISTER_EVENTS = ["meter_value", "connector_soc"] as const;
export type RegisterEvent = (typeof REGISTER_EVENTS)[number];

/**
 * The `meter_value` and `connector_soc` events of a station. A connector that
 * charges changes its register every second, and as long as somebody hears each
 * change it has to compute that second when it passes; with no listener it
 * computes the seconds when their result is asked for. So the two events are
 * wired to the connectors only while a listener wants them.
 */
export class RegisterFollowers {
  private readonly followers = { meter_value: 0, connector_soc: 0 };
  private readonly connectors = new Map<Connector, number>();
  private wired: Array<() => void> = [];

  /** Told when a register or SoC moved, by one change or by many. It does not
   *  follow them: a connector that charges computes no second for it. */
  onMoved: (() => void) | undefined;

  constructor(private readonly emit: (evt: CLIEvent) => void) {}

  /** Somebody wants every one of `events` from now on. Returns the way to
   *  stop. */
  follow(events: readonly RegisterEvent[] = REGISTER_EVENTS): () => void {
    this.count(events, 1);
    let stopped = false;
    return () => {
      if (stopped) return;
      stopped = true;
      this.count(events, -1);
    };
  }

  private count(events: readonly RegisterEvent[], by: 1 | -1): void {
    const before = this.wanted().length;
    for (const event of events) this.followers[event] += by;
    if (this.wanted().length !== before) this.rewire();
  }

  private wanted(): RegisterEvent[] {
    return REGISTER_EVENTS.filter((event) => this.followers[event] > 0);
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
    this.unwire();
    this.wire();
  }

  private wire(): void {
    const { meter_value: register, connector_soc: soc } = this.followers;
    for (const [{ events }, connectorId] of this.connectors) {
      if (register > 0)
        this.wired.push(
          events.on("meterValueChange", ({ meterValue }) =>
            this.emit({
              event: "meter_value",
              data: { connectorId, meterValue },
            }),
          ),
        );
      if (soc > 0)
        this.wired.push(
          events.on("socChange", ({ soc }) =>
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
