import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  RemoteSubscriptions,
  type RemoteSubscriptionsHost,
} from "./RemoteSubscriptions";

type Call = { method: string; params: unknown; cpId?: string };

function setup(
  opts: {
    subscribeResult?: (scope: string) => unknown;
    failSubscribe?: (scope: string) => boolean;
    config?: unknown;
    definitions?: unknown[];
  } = {},
) {
  const calls: Call[] = [];
  const host = {
    rpc: vi.fn(async (method: string, params: unknown, cpId?: string) => {
      calls.push({ method, params, cpId });
      if (method === "events.subscribe") {
        const scope = (params as { scope: string }).scope;
        if (opts.failSubscribe?.(scope)) throw new Error(`no ${scope}`);
        return (
          opts.subscribeResult?.(scope) ?? { snapshot: { cps: [], perCp: {} } }
        );
      }
      return undefined;
    }),
    loadConfig: vi.fn(async () => (opts.config ?? null) as never),
    listScenarioDefinitions: vi.fn(
      async () => (opts.definitions ?? []) as never,
    ),
    activeStateHistory: new Map(),
    activeScenarioStatus: new Map(),
  } as unknown as RemoteSubscriptionsHost & {
    rpc: ReturnType<typeof vi.fn>;
  };
  const subs = new RemoteSubscriptions(host);
  return { subs, host, calls };
}

const cpItem = (cpId: string, status = "Available", connectors = 1) => ({
  cpId,
  status,
  connectors,
});

const statusWire = (id: string) => ({
  id,
  status: "Available",
  error: "",
  connectors: [],
  heartbeat: { intervalSeconds: 30, lastSentAt: null },
  networkSim: null,
  config: { wsUrl: "ws://x", connectors: 0 },
});

const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

let errorSpy: ReturnType<typeof vi.spyOn>;
let warnSpy: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
  warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  errorSpy.mockRestore();
  warnSpy.mockRestore();
});

describe("charge point subscriptions", () => {
  it("subscribes the scope once however many handlers join", async () => {
    const { subs, calls } = setup();
    subs.subscribe("CP1", () => {});
    subs.subscribe("CP1", () => {});
    await flush();
    expect(calls.filter((c) => c.method === "events.subscribe")).toHaveLength(
      1,
    );
    expect(calls[0].params).toEqual({ scope: "CP1", snapshot: "scope" });
  });

  it("delivers the subscribe snapshot as events to every handler", async () => {
    const { subs } = setup({
      subscribeResult: () => ({
        snapshot: { cps: [], perCp: { CP1: statusWire("CP1") } },
      }),
    });
    const a: unknown[] = [];
    const b: unknown[] = [];
    subs.subscribe("CP1", (e) => a.push(e));
    subs.subscribe("CP1", (e) => b.push(e));
    await flush();
    expect(a[0]).toEqual({ type: "status", status: "Available" });
    expect(b).toEqual(a);
  });

  it("queues an envelope that arrives before the snapshot and delivers it after", async () => {
    let release!: (v: unknown) => void;
    const { subs, host } = setup();
    host.rpc.mockImplementation(
      (method: string) =>
        new Promise((resolve) => {
          if (method === "events.subscribe") release = resolve;
          else resolve(undefined);
        }),
    );
    const seen: { type: string }[] = [];
    subs.subscribe("CP1", (e) => seen.push(e as never));
    subs.handleEnvelope({
      kind: "cp",
      cpId: "CP1",
      evt: { event: "connected", data: {} },
    } as never);
    expect(seen).toEqual([]);
    release({ snapshot: { cps: [], perCp: { CP1: statusWire("CP1") } } });
    await flush();
    expect(seen.map((e) => e.type)).toEqual([
      "status",
      "heartbeat",
      "connected",
    ]);
  });

  it("delivers a live envelope straight away once ready", async () => {
    const { subs } = setup();
    const seen: { type: string }[] = [];
    subs.subscribe("CP1", (e) => seen.push(e as never));
    await flush();
    subs.handleEnvelope({
      kind: "cp",
      cpId: "CP1",
      evt: { event: "connected", data: {} },
    } as never);
    expect(seen.at(-1)).toEqual({ type: "connected" });
  });

  it("ignores an envelope for a charge point nobody subscribed", async () => {
    const { subs } = setup();
    const seen: unknown[] = [];
    subs.subscribe("CP1", (e) => seen.push(e));
    await flush();
    const before = seen.length;
    subs.handleEnvelope({
      kind: "cp",
      cpId: "OTHER",
      evt: { event: "connected", data: {} },
    } as never);
    expect(seen.length).toBe(before);
  });

  it("a throwing handler does not stop the others", async () => {
    const { subs } = setup();
    const seen: unknown[] = [];
    subs.subscribe("CP1", () => {
      throw new Error("bad handler");
    });
    subs.subscribe("CP1", (e) => seen.push(e));
    await flush();
    subs.handleEnvelope({
      kind: "cp",
      cpId: "CP1",
      evt: { event: "connected", data: {} },
    } as never);
    expect(seen.at(-1)).toEqual({ type: "connected" });
    expect(errorSpy).toHaveBeenCalled();
  });

  it("the last unsubscribe sends events.unsubscribe for the scope", async () => {
    const { subs, calls } = setup();
    const off1 = subs.subscribe("CP1", () => {});
    const off2 = subs.subscribe("CP1", () => {});
    await flush();
    off1();
    expect(calls.some((c) => c.method === "events.unsubscribe")).toBe(false);
    off2();
    expect(calls.filter((c) => c.method === "events.unsubscribe")).toEqual([
      {
        method: "events.unsubscribe",
        params: { scope: "CP1" },
        cpId: undefined,
      },
    ]);
    expect(subs.subs.size).toBe(0);
  });

  it("calling an unsubscribe twice is harmless", async () => {
    const { subs, calls } = setup();
    const off = subs.subscribe("CP1", () => {});
    await flush();
    off();
    off();
    expect(calls.filter((c) => c.method === "events.unsubscribe")).toHaveLength(
      1,
    );
  });

  it("a failed subscribe is reported to the handlers as an error event", async () => {
    const { subs } = setup({ failSubscribe: () => true });
    const seen: unknown[] = [];
    subs.subscribe("CP1", (e) => seen.push(e));
    await flush();
    expect(seen).toEqual([{ type: "error", error: "no CP1" }]);
  });

  it("a handler joining a ready subscription gets the cached snapshot", async () => {
    const { subs } = setup({
      subscribeResult: () => ({
        snapshot: { cps: [], perCp: { CP1: statusWire("CP1") } },
      }),
    });
    subs.subscribe("CP1", () => {});
    await flush();
    const late: { type: string }[] = [];
    subs.subscribe("CP1", (e) => late.push(e as never));
    expect(late).toEqual([]);
    await flush();
    expect(late[0]).toEqual({ type: "status", status: "Available" });
  });

  it("a handler removed before the microtask is not called", async () => {
    const { subs } = setup({
      subscribeResult: () => ({
        snapshot: { cps: [], perCp: { CP1: statusWire("CP1") } },
      }),
    });
    subs.subscribe("CP1", () => {});
    await flush();
    const late = vi.fn();
    const off = subs.subscribe("CP1", late);
    off();
    await flush();
    expect(late).not.toHaveBeenCalled();
  });
});

describe("registry subscription", () => {
  it("sends a snapshot of the registry, then changes", async () => {
    const { subs } = setup({
      subscribeResult: () => ({
        snapshot: { cps: [cpItem("A"), cpItem("B")], perCp: {} },
      }),
    });
    const seen: { type: string; cps?: { id: string }[]; change?: string }[] =
      [];
    subs.subscribeRegistry((e) => seen.push(e as never));
    await flush();
    expect(seen[0].type).toBe("snapshot");
    expect(seen[0].cps?.map((c) => c.id)).toEqual(["A", "B"]);
    subs.handleEnvelope({
      kind: "registry",
      change: "added",
      cp: cpItem("C"),
    } as never);
    expect(seen.at(-1)).toMatchObject({ type: "change", change: "added" });
    expect([...subs.registryCache.keys()]).toEqual(["A", "B", "C"]);
  });

  it("a removed change drops the charge point from the cache", async () => {
    const { subs } = setup({
      subscribeResult: () => ({ snapshot: { cps: [cpItem("A")], perCp: {} } }),
    });
    subs.subscribeRegistry(() => {});
    await flush();
    subs.handleEnvelope({
      kind: "registry",
      change: "removed",
      cp: cpItem("A"),
    } as never);
    expect(subs.registryCache.size).toBe(0);
  });

  it("a reset clears the cache and says so", async () => {
    const { subs } = setup({
      subscribeResult: () => ({ snapshot: { cps: [cpItem("A")], perCp: {} } }),
    });
    const seen: unknown[] = [];
    subs.subscribeRegistry((e) => seen.push(e));
    await flush();
    subs.handleEnvelope({ kind: "registry", change: "reset" } as never);
    expect(seen.at(-1)).toEqual({ type: "change", change: "reset" });
    expect(subs.registryCache.size).toBe(0);
  });

  it("queues changes until the first snapshot, then delivers them in order", async () => {
    let release!: (v: unknown) => void;
    const { subs, host } = setup();
    host.rpc.mockImplementation(
      () => new Promise((resolve) => (release = resolve)),
    );
    const seen: { type: string; change?: string }[] = [];
    subs.subscribeRegistry((e) => seen.push(e as never));
    subs.handleEnvelope({
      kind: "registry",
      change: "added",
      cp: cpItem("N"),
    } as never);
    expect(seen).toEqual([]);
    release({ snapshot: { cps: [cpItem("A")], perCp: {} } });
    await flush();
    expect(seen.map((e) => e.type)).toEqual(["snapshot", "change"]);
  });

  it("the last unsubscribe sends events.unsubscribe for registry", async () => {
    const { subs, calls } = setup();
    const off = subs.subscribeRegistry(() => {});
    await flush();
    off();
    expect(calls.at(-1)).toMatchObject({
      method: "events.unsubscribe",
      params: { scope: "registry" },
    });
  });

  it("an envelope with no registry subscriber is dropped", () => {
    const { subs } = setup();
    expect(() =>
      subs.handleEnvelope({
        kind: "registry",
        change: "added",
        cp: cpItem("A"),
      } as never),
    ).not.toThrow();
    expect(subs.registryCache.size).toBe(0);
  });

  it("a file-reload envelope never reaches the registry handler", async () => {
    const { subs } = setup();
    const seen: unknown[] = [];
    subs.subscribeRegistry((e) => seen.push(e));
    await flush();
    const before = seen.length;
    subs.handleEnvelope({ kind: "file-reload" } as never);
    expect(seen.length).toBe(before);
  });
});

describe("config subscription", () => {
  it("loads the config, then follows config envelopes", async () => {
    const { subs, host } = setup({ config: { a: 1 } });
    const seen: unknown[] = [];
    subs.subscribeConfig((c) => seen.push(c));
    await flush();
    expect(host.loadConfig).toHaveBeenCalledTimes(1);
    expect(seen).toEqual([{ a: 1 }]);
    subs.handleEnvelope({ kind: "config", config: { a: 2 } } as never);
    expect(seen.at(-1)).toEqual({ a: 2 });
  });

  it("a handler joining later gets the current value", async () => {
    const { subs } = setup({ config: { a: 1 } });
    subs.subscribeConfig(() => {});
    await flush();
    const late: unknown[] = [];
    subs.subscribeConfig((c) => late.push(c));
    await flush();
    expect(late).toEqual([{ a: 1 }]);
  });

  it("a null config is delivered as null", async () => {
    const { subs } = setup({ config: null });
    const seen: unknown[] = [];
    subs.subscribeConfig((c) => seen.push(c));
    await flush();
    expect(seen).toEqual([null]);
  });

  it("the last unsubscribe sends events.unsubscribe for config", async () => {
    const { subs, calls } = setup();
    const off = subs.subscribeConfig(() => {});
    await flush();
    off();
    expect(calls.at(-1)).toMatchObject({
      method: "events.unsubscribe",
      params: { scope: "config" },
    });
  });

  it("a failed config subscribe only warns", async () => {
    const { subs } = setup({ failSubscribe: (s) => s === "config" });
    const seen: unknown[] = [];
    subs.subscribeConfig((c) => seen.push(c));
    await flush();
    expect(warnSpy).toHaveBeenCalled();
  });
});

describe("scenario definition subscriptions", () => {
  it("lists the definitions for the charge point and connector", async () => {
    const { subs, host } = setup({ definitions: [{ id: "s1" }] });
    const seen: unknown[] = [];
    subs.subscribeScenarioDefinitions("CP1", 2, (d) => seen.push(d));
    await flush();
    expect(host.listScenarioDefinitions).toHaveBeenCalledWith("CP1", 2);
    expect(seen).toEqual([[{ id: "s1" }]]);
  });

  it("subscribes the shared scope once for several keys", async () => {
    const { subs, calls } = setup();
    subs.subscribeScenarioDefinitions("CP1", 1, () => {});
    subs.subscribeScenarioDefinitions("CP1", null, () => {});
    subs.subscribeScenarioDefinitions("CP2", 1, () => {});
    await flush();
    expect(
      calls.filter(
        (c) =>
          c.method === "events.subscribe" &&
          (c.params as { scope: string }).scope === "scenario-definitions",
      ),
    ).toHaveLength(1);
  });

  it("an envelope goes only to the key it names", async () => {
    const { subs } = setup();
    const a: unknown[] = [];
    const b: unknown[] = [];
    subs.subscribeScenarioDefinitions("CP1", 1, (d) => a.push(d));
    subs.subscribeScenarioDefinitions("CP1", null, (d) => b.push(d));
    await flush();
    subs.handleEnvelope({
      kind: "scenario-definitions",
      cpId: "CP1",
      connectorId: 1,
      definitions: [{ id: "x" }],
    } as never);
    expect(a.at(-1)).toEqual([{ id: "x" }]);
    expect(b.at(-1)).toEqual([]);
  });

  it("the scope is unsubscribed only when the last key goes", async () => {
    const { subs, calls } = setup();
    const off1 = subs.subscribeScenarioDefinitions("CP1", 1, () => {});
    const off2 = subs.subscribeScenarioDefinitions("CP2", 1, () => {});
    await flush();
    off1();
    expect(calls.some((c) => c.method === "events.unsubscribe")).toBe(false);
    off2();
    expect(calls.at(-1)).toMatchObject({
      method: "events.unsubscribe",
      params: { scope: "scenario-definitions" },
    });
  });

  it("each handler gets its own copy of the definitions", async () => {
    const { subs } = setup();
    const a: unknown[][] = [];
    const b: unknown[][] = [];
    subs.subscribeScenarioDefinitions("CP1", 1, (d) => a.push(d));
    subs.subscribeScenarioDefinitions("CP1", 1, (d) => b.push(d));
    await flush();
    subs.handleEnvelope({
      kind: "scenario-definitions",
      cpId: "CP1",
      connectorId: 1,
      definitions: [{ id: "x" }],
    } as never);
    expect(a.at(-1)).not.toBe(b.at(-1));
  });
});

describe("reconnect", () => {
  it("markSubscriptionsNotReady queues envelopes again", async () => {
    const { subs } = setup();
    const seen: unknown[] = [];
    subs.subscribe("CP1", (e) => seen.push(e));
    await flush();
    subs.markSubscriptionsNotReady();
    const before = seen.length;
    subs.handleEnvelope({
      kind: "cp",
      cpId: "CP1",
      evt: { event: "connected", data: {} },
    } as never);
    expect(seen.length).toBe(before);
  });

  it("resubscribes every active scope and refetches logs, history and status", async () => {
    const { subs, host, calls } = setup({ config: { a: 1 } });
    subs.subscribe("CP1", () => {});
    subs.subscribeRegistry(() => {});
    subs.subscribeConfig(() => {});
    await flush();
    host.activeStateHistory.set("CP1", { limit: 5 } as never);
    host.activeScenarioStatus.set("k", {
      cpId: "CP1",
      connector: 1,
      scenarioId: "s",
    });
    calls.length = 0;
    subs.scheduleReconnectResync();
    await flush();
    const scopes = calls
      .filter((c) => c.method === "events.subscribe")
      .map((c) => (c.params as { scope: string }).scope)
      .sort();
    expect(scopes).toEqual(["CP1", "config", "registry"]);
    expect(calls.find((c) => c.method === "logs.get")?.params).toEqual({
      cpId: "CP1",
    });
    expect(calls.find((c) => c.method === "get_state_history")).toMatchObject({
      params: { options: { limit: 5 } },
      cpId: "CP1",
    });
    expect(calls.find((c) => c.method === "scenario_status")).toMatchObject({
      params: { connector: 1, scenarioId: "s" },
      cpId: "CP1",
    });
    expect(host.loadConfig).toHaveBeenCalledTimes(2);
  });

  it("several scheduled resyncs in a row run once", async () => {
    const { subs, calls } = setup();
    subs.subscribe("CP1", () => {});
    await flush();
    calls.length = 0;
    subs.scheduleReconnectResync();
    subs.scheduleReconnectResync();
    subs.scheduleReconnectResync();
    await flush();
    expect(calls.filter((c) => c.method === "events.subscribe")).toHaveLength(
      1,
    );
  });

  it("a scope that fails to resubscribe only warns and the others go on", async () => {
    let failing = false;
    const { subs, calls } = setup({
      failSubscribe: (scope) => failing && scope === "CP1",
    });
    subs.subscribe("CP1", () => {});
    subs.subscribeRegistry(() => {});
    await flush();
    failing = true;
    calls.length = 0;
    subs.scheduleReconnectResync();
    await flush();
    expect(warnSpy).toHaveBeenCalled();
    expect(
      calls.some(
        (c) =>
          c.method === "events.subscribe" &&
          (c.params as { scope: string }).scope === "registry",
      ),
    ).toBe(true);
  });

  it("dispose forgets every subscription", async () => {
    const { subs } = setup();
    const seen: unknown[] = [];
    subs.subscribe("CP1", (e) => seen.push(e));
    subs.subscribeRegistry((e) => seen.push(e));
    await flush();
    subs.dispose();
    const before = seen.length;
    subs.handleEnvelope({
      kind: "cp",
      cpId: "CP1",
      evt: { event: "connected", data: {} },
    } as never);
    subs.handleEnvelope({
      kind: "registry",
      change: "added",
      cp: cpItem("Z"),
    } as never);
    expect(seen.length).toBe(before);
    expect(subs.subs.size).toBe(0);
  });
});
