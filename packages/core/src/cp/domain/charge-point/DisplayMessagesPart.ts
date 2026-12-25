import { DISPLAY_MESSAGES_COUNT_KEY } from "../device-model/variablesDisplayMessage";
import {
  DEFAULT_MAX_DISPLAY_MESSAGES,
  DisplayMessageStore,
} from "../display/DisplayMessageStore";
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
  private restored = false;

  constructor(private readonly ctx: StationContext) {}

  get store(): DisplayMessageStore {
    if (this.created) return this.created;
    const ctx = this.ctx;
    const store = new DisplayMessageStore(
      displayMessageCapabilities({
        ocppVersion: ctx.ocppVersion(),
        connectors: ctx.connectors,
        configuration: ctx.configuration,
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

  /**
   * OCPP 2.x (O01.FR.10): from now on each change is
   * written through the station store, and what is stored comes back. An
   * expired message is dropped (and deleted) on the way in. The messages of a
   * transaction that did not come back go at the first CSMS call that reads
   * them, as the connectors are restored after this runs.
   */
  start(): void {
    if (this.restored) return;
    this.restored = true;
    const store = this.store;
    const station = this.ctx.store();
    // Listening first: an expired stored message is deleted on restore.
    store.onChange((change) =>
      station.changed(
        change.kind === "set"
          ? { slice: "displayMessages", save: change.message }
          : { slice: "displayMessages", delete: change.message.id },
      ),
    );
    store.restore(station.loadDisplayMessages());
    // DisplayMessageCtrlr.DisplayMessages: the messages stored now.
    const configuration = this.ctx.configuration();
    const publishCount = () =>
      configuration.defineRuntimeIntegerKey(
        DISPLAY_MESSAGES_COUNT_KEY,
        store.size,
        { min: 0, max: DEFAULT_MAX_DISPLAY_MESSAGES },
      );
    publishCount();
    store.onChange(publishCount);
  }
}
