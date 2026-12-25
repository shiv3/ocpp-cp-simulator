import { DisplayMessageStore } from "../display/DisplayMessageStore";
import { displayMessageCapabilities } from "../display/displayMessageCapabilities";
import type { StationContext } from "./ChargePointCollaborators";

/**
 * Owner of the station's display messages (OCPP 2.x, O01-O06). The store is
 * built on first use, when the connectors and the station's timers exist; a
 * station that never uses it never builds one. The messages are the
 * `displayMessages` slice of the station state and the expiry is a station
 * timer, so disposing the station releases both.
 */
export class DisplayMessagesPart {
  private created: DisplayMessageStore | undefined;

  constructor(private readonly ctx: StationContext) {}

  get store(): DisplayMessageStore {
    if (this.created) return this.created;
    const ctx = this.ctx;
    const store = new DisplayMessageStore(
      displayMessageCapabilities({
        ocppVersion: ctx.ocppVersion(),
        connectors: ctx.connectors,
      }),
      ctx.clock(),
      ctx.stationState(),
      ctx.timers(),
    );
    // O02.FR.02: a transaction's display messages go when it ends.
    for (const connector of ctx.connectors().values()) {
      connector.events.on("transactionChange", () => store.pruneTransactions());
    }
    this.created = store;
    return store;
  }
}
