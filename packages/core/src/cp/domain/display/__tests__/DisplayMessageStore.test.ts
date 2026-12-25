import { describe, expect, it } from "vitest";
import { VirtualClock } from "../../../shared/clock";
import {
  DisplayMessageStore,
  MESSAGE_FORMATS_V201,
  MESSAGE_PRIORITIES,
  MESSAGE_STATES_V201,
  type DisplayMessage,
  type DisplayMessageCapabilities,
  type DisplayMessageChange,
} from "../DisplayMessageStore";
import { StationState } from "../../services/StationState";
import { StationTimers } from "../../services/StationTimers";

const START = Date.UTC(2030, 0, 1);

function setup(overrides: Partial<DisplayMessageCapabilities> = {}) {
  const clock = new VirtualClock({ start: START });
  const transactions = new Set<string>(["tx-1"]);
  const caps: DisplayMessageCapabilities = {
    enabled: () => true,
    maxMessages: () => 3,
    supportedFormats: () => MESSAGE_FORMATS_V201,
    supportedPriorities: () => MESSAGE_PRIORITIES,
    supportedStates: () => MESSAGE_STATES_V201,
    knowsTransaction: (id) => transactions.has(id),
    knowsDisplay: (d) => d.name === "Display" && d.instance === undefined,
    ...overrides,
  };
  const station = new StationState();
  const store = new DisplayMessageStore(
    caps,
    clock,
    station,
    new StationTimers(clock, station),
  );
  const changes: DisplayMessageChange[] = [];
  store.onChange((c) => changes.push(c));
  return { clock, store, transactions, changes };
}

const msg = (
  id: number,
  rest: Partial<DisplayMessage> = {},
): DisplayMessage => ({
  id,
  priority: "NormalCycle",
  message: { format: "UTF8", language: "en", content: `message ${id}` },
  ...rest,
});

const iso = (ms: number) => new Date(ms).toISOString();

describe("DisplayMessageStore.set", () => {
  it("stores an accepted message (O01 scenario)", () => {
    const { store, changes } = setup();
    expect(store.set(msg(1)).status).toBe("Accepted");
    expect(store.list()).toEqual([msg(1)]);
    expect(changes).toEqual([{ kind: "set", message: msg(1) }]);
  });

  it("answers NotSupportedPriority for a priority the station lacks (O01.FR.01, O02.FR.03)", () => {
    const { store } = setup({ supportedPriorities: () => ["NormalCycle"] });
    expect(store.set(msg(1, { priority: "AlwaysFront" })).status).toBe(
      "NotSupportedPriority",
    );
    expect(store.size).toBe(0);
  });

  it("answers NotSupportedState for a state the station lacks (O01.FR.02, O02.FR.04)", () => {
    const { store } = setup({ supportedStates: () => ["Idle"] });
    expect(store.set(msg(1, { state: "Charging" })).status).toBe(
      "NotSupportedState",
    );
    expect(store.set(msg(2, { state: "Idle" })).status).toBe("Accepted");
  });

  it("answers NotSupportedMessageFormat for any content in an unsupported format (O01.FR.03, O02.FR.05)", () => {
    const { store } = setup({ supportedFormats: () => ["ASCII", "UTF8"] });
    expect(
      store.set(msg(1, { message: { format: "HTML", content: "<b>x</b>" } }))
        .status,
    ).toBe("NotSupportedMessageFormat");
    expect(
      store.set(
        msg(2, {
          messageExtra: [{ format: "URI", content: "https://example.com" }],
        }),
      ).status,
    ).toBe("NotSupportedMessageFormat");
  });

  it("answers UnknownTransaction for a transaction that is not ongoing (O02.FR.01)", () => {
    const { store } = setup();
    expect(store.set(msg(1, { transactionId: "tx-9" })).status).toBe(
      "UnknownTransaction",
    );
    expect(store.set(msg(2, { transactionId: "tx-1" })).status).toBe(
      "Accepted",
    );
  });

  it("rejects a message for an unknown display (O01.FR.22)", () => {
    const { store } = setup();
    expect(
      store.set(msg(1, { display: { name: "Display", instance: "rear" } }))
        .status,
    ).toBe("Rejected");
    expect(store.set(msg(2, { display: { name: "Display" } })).status).toBe(
      "Accepted",
    );
  });

  it("rejects a message beyond DisplayMessages.maxLimit, but not a replacement (O01.FR.11, O02.FR.11)", () => {
    const { store } = setup();
    for (const id of [1, 2, 3]) {
      expect(store.set(msg(id)).status).toBe("Accepted");
    }
    expect(store.set(msg(4)).status).toBe("Rejected");
    expect(store.set(msg(3, { priority: "InFront" })).status).toBe("Accepted");
    expect(store.size).toBe(3);
  });

  it("rejects everything while disabled", () => {
    const { store } = setup({ enabled: () => false });
    expect(store.set(msg(1)).status).toBe("Rejected");
  });

  it("replaces the message with the same id, all parameters included (O06.FR.01)", () => {
    const { store } = setup();
    store.set(msg(15, { state: "Idle" }));
    const next = msg(15, {
      priority: "InFront",
      message: { format: "ASCII", content: "new" },
    });
    const outcome = store.set(next);
    expect(outcome.status).toBe("Accepted");
    expect(outcome.replaced).toEqual(msg(15, { state: "Idle" }));
    expect(store.list()).toEqual([next]);
  });

  it("replaces the AlwaysFront message already set (O01.FR.16, O02.FR.18)", () => {
    const { store, changes } = setup();
    store.set(msg(1, { priority: "AlwaysFront" }));
    store.set(msg(2));
    const outcome = store.set(msg(3, { priority: "AlwaysFront" }));
    expect(outcome.displaced?.map((m) => m.id)).toEqual([1]);
    expect(store.list().map((m) => m.id)).toEqual([2, 3]);
    expect(changes).toContainEqual({
      kind: "removed",
      message: msg(1, { priority: "AlwaysFront" }),
      cause: "displaced",
    });
  });

  it("keeps a copy: a later change to the request object does not leak in", () => {
    const { store } = setup();
    const m = { ...msg(1), message: { format: "UTF8", content: "a" } };
    store.set(m);
    m.message.content = "b";
    expect(store.list()[0].message.content).toBe("a");
  });
});

describe("DisplayMessageStore queries and removal", () => {
  it("filters by ids, priority and state together (O04)", () => {
    const { store } = setup({ maxMessages: () => 10 });
    store.set(msg(1, { priority: "InFront", state: "Idle" }));
    store.set(msg(2, { priority: "InFront", state: "Charging" }));
    store.set(msg(3, { state: "Idle" }));
    expect(store.select({}).map((m) => m.id)).toEqual([1, 2, 3]);
    expect(store.select({ ids: [3, 1] }).map((m) => m.id)).toEqual([1, 3]);
    expect(store.select({ priority: "InFront" }).map((m) => m.id)).toEqual([
      1, 2,
    ]);
    expect(store.select({ state: "Idle" }).map((m) => m.id)).toEqual([1, 3]);
    expect(
      store.select({ priority: "InFront", state: "Idle" }).map((m) => m.id),
    ).toEqual([1]);
    expect(store.select({ ids: [9] })).toEqual([]);
  });

  it("clears a message by id and tells an unknown one (O05.FR.01, FR.02)", () => {
    const { store } = setup();
    store.set(msg(12));
    expect(store.clear(12)).toBe(true);
    expect(store.clear(12)).toBe(false);
    expect(store.size).toBe(0);
  });

  it("displays a message only from its startDateTime (O01.FR.06)", async () => {
    const { clock, store } = setup();
    store.set(msg(1, { startDateTime: iso(START + 60_000) }));
    expect(store.views()).toEqual([
      { message: expect.objectContaining({ id: 1 }), displayed: false },
    ]);
    await clock.advanceBy(60_000);
    expect(store.views()[0].displayed).toBe(true);
  });

  it("removes a message once its endDateTime passed on the station clock (O01.FR.07, O02.FR.07)", async () => {
    const { clock, store, changes } = setup();
    store.set(msg(1, { endDateTime: iso(START + 30_000) }));
    store.set(msg(2, { endDateTime: iso(START + 90_000) }));
    await clock.advanceBy(30_000);
    expect(store.list().map((m) => m.id)).toEqual([2]);
    expect(changes).toContainEqual({
      kind: "removed",
      message: expect.objectContaining({ id: 1 }),
      cause: "expired",
    });
    await clock.advanceBy(60_000);
    expect(store.list()).toEqual([]);
  });

  it("keeps a message that ends beyond the longest timer delay until it ends (O01.FR.07)", async () => {
    const { clock, store } = setup();
    const sixtyDays = 60 * 24 * 3600 * 1000;
    store.set(msg(1, { endDateTime: iso(START + sixtyDays) }));
    await clock.advanceBy(1000);
    expect(store.list().map((m) => m.id)).toEqual([1]);
    expect(clock.pending).toBe(1);
    await clock.advanceBy(sixtyDays);
    expect(store.list()).toEqual([]);
  });

  it("removes the messages of a transaction once it ended (O02.FR.02)", () => {
    const { store, transactions } = setup();
    store.set(msg(1, { transactionId: "tx-1" }));
    store.set(msg(2));
    transactions.delete("tx-1");
    store.pruneTransactions();
    expect(store.list().map((m) => m.id)).toEqual([2]);
  });

  it("restores stored messages without events and drops the expired ones (O01.FR.10)", () => {
    const { store, changes } = setup();
    store.restore([msg(1), msg(2, { endDateTime: iso(START - 1) })]);
    expect(store.list().map((m) => m.id)).toEqual([1]);
    expect(changes.filter((c) => c.kind === "set")).toEqual([]);
  });

  it("arms no timer after dispose", async () => {
    const { clock, store } = setup();
    store.dispose();
    store.set(msg(1, { endDateTime: iso(START + 1000) }));
    expect(clock.pending).toBe(0);
  });
});
