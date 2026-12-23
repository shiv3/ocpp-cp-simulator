import { describe, expect, it } from "bun:test";
import { CPRegistry } from "../CPRegistry";
import { EventBus } from "../eventBus";
import { createRuntimeDeps, runRpc } from "../socketServer";
import type { CLIEvent } from "../../service/cliEvents";

/** #931: electrical.limit.* on a real daemon runtime, over the public RPC. */
const CP_ID = "CPELEC";

function setup() {
  const bus = new EventBus();
  const registry = new CPRegistry(bus, null);
  const deps = createRuntimeDeps({ registry, bus });
  registry.create(
    {
      cpId: CP_ID,
      wsUrl: "ws://127.0.0.1:65534/never",
      connectors: 2,
      vendor: "test",
      model: "test",
      basicAuth: null,
    },
    { seedDefault: false },
  );
  const events: CLIEvent[] = [];
  bus.subscribe(CP_ID, (env) => {
    if (env.evt.event === "electrical_limit") events.push(env.evt);
  });
  return { deps, registry, events };
}

type Status = {
  connectors: Array<{ id: number; electricalLimit?: unknown }>;
};

async function rpcError(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (err) {
    return (err as { code: string }).code;
  }
  return "no error";
}

describe("electrical.limit.* (#931)", () => {
  it("sets, reads, renews and clears a limit; the status and events follow", async () => {
    const { deps, registry, events } = setup();
    try {
      const before = (await runRpc(deps, {
        method: "status",
        cpId: CP_ID,
      })) as Status;
      expect(before.connectors.every((c) => !("electricalLimit" in c))).toBe(
        true,
      );

      const set = await runRpc(deps, {
        method: "electrical.limit.set",
        params: {
          cpId: CP_ID,
          connectorId: 1,
          source: "site-ems",
          maxPowerW: 6000,
          ttlMs: 60_000,
        },
      });
      expect(set).toMatchObject({
        limit: {
          connectorId: 1,
          source: "site-ems",
          maxPowerW: 6000,
          side: "grid",
        },
        effective: {
          connectorId: 1,
          externalCapW: 6000,
          boundW: 6000,
          limitedBy: "external",
        },
      });

      // A second, looser source does not move the cap: min wins, no event.
      await runRpc(deps, {
        method: "electrical.limit.set",
        params: {
          cpId: CP_ID,
          connectorId: 1,
          source: "dso",
          maxPowerW: 9000,
        },
      });

      const got = (await runRpc(deps, {
        method: "electrical.limit.get",
        params: { cpId: CP_ID },
      })) as {
        limits: Array<{ source: string }>;
        connectors: Array<{ connectorId: number; externalCapW: number | null }>;
      };
      expect(got.limits.map((l) => l.source)).toEqual(["dso", "site-ems"]);
      expect(got.connectors).toEqual([
        {
          connectorId: 1,
          externalCapW: 6000,
          boundW: 6000,
          limitedBy: "external",
        },
        // No limit on connector 2: the default vehicle ceiling binds.
        {
          connectorId: 2,
          externalCapW: null,
          boundW: null,
          limitedBy: "vehicle",
        },
      ]);

      const status = (await runRpc(deps, {
        method: "status",
        cpId: CP_ID,
      })) as Status;
      expect(
        status.connectors.find((c) => c.id === 1)?.electricalLimit,
      ).toMatchObject({
        externalCapW: 6000,
        limitedBy: "external",
      });
      expect(
        "electricalLimit" in status.connectors.find((c) => c.id === 2)!,
      ).toBe(false);

      const renewed = (await runRpc(deps, {
        method: "electrical.limit.renew",
        params: {
          cpId: CP_ID,
          connectorId: 1,
          source: "site-ems",
          ttlMs: 120_000,
        },
      })) as { limit: { setAt: number; validUntil: number } };
      expect(renewed.limit.validUntil - renewed.limit.setAt).toBe(120_000);

      const cleared = await runRpc(deps, {
        method: "electrical.limit.clear",
        params: { cpId: CP_ID, connectorId: 1, source: "site-ems" },
      });
      // The other source still binds.
      expect(cleared).toMatchObject({
        cleared: 1,
        effective: { externalCapW: 9000, limitedBy: "external" },
      });
      await runRpc(deps, {
        method: "electrical.limit.clear",
        params: { cpId: CP_ID, connectorId: 1 },
      });

      // One event per change of the effective cap: 6 kW, 9 kW, none.
      expect(
        events.map((e) => {
          const d = e.data as { reason: string; externalCapW: number | null };
          return [d.reason, d.externalCapW];
        }),
      ).toEqual([
        ["set", 6000],
        ["clear", 9000],
        ["clear", null],
      ]);
    } finally {
      registry.remove(CP_ID);
    }
  });

  it("a lease that runs out drops the limit and says so", async () => {
    const { deps, registry, events } = setup();
    try {
      await runRpc(deps, {
        method: "electrical.limit.set",
        params: {
          cpId: CP_ID,
          connectorId: 2,
          source: "ems",
          maxCurrentA: 10,
          ttlMs: 30,
        },
      });
      await new Promise((resolve) => setTimeout(resolve, 150));
      const got = (await runRpc(deps, {
        method: "electrical.limit.get",
        params: { cpId: CP_ID, connectorId: 2 },
      })) as {
        limits: unknown[];
        connectors: Array<{ externalCapW: unknown }>;
      };
      expect(got.limits).toEqual([]);
      expect(got.connectors[0].externalCapW).toBeNull();
      expect(events.map((e) => (e.data as { reason: string }).reason)).toEqual([
        "set",
        "expire",
      ]);
    } finally {
      registry.remove(CP_ID);
    }
  });

  it("refuses bad requests", async () => {
    const { deps, registry } = setup();
    try {
      expect(
        await rpcError(
          runRpc(deps, {
            method: "electrical.limit.set",
            params: { cpId: CP_ID, connectorId: 1, source: "ems" },
          }),
        ),
      ).toBe("invalid_params");
      expect(
        await rpcError(
          runRpc(deps, {
            method: "electrical.limit.set",
            params: {
              cpId: "nope",
              connectorId: 1,
              source: "ems",
              maxPowerW: 1,
            },
          }),
        ),
      ).toBe("not_found");
      expect(
        await rpcError(
          runRpc(deps, {
            method: "electrical.limit.set",
            params: {
              cpId: CP_ID,
              connectorId: 3,
              source: "ems",
              maxPowerW: 1,
            },
          }),
        ),
      ).toBe("not_found");
      expect(
        await rpcError(
          runRpc(deps, {
            method: "electrical.limit.renew",
            params: { cpId: CP_ID, connectorId: 1, source: "ems" },
          }),
        ),
      ).toBe("not_found");
      expect(
        await rpcError(
          runRpc(deps, {
            method: "electrical.limit.set",
            params: {
              cpId: CP_ID,
              connectorId: 1,
              source: "Bad Source",
              maxPowerW: 1,
            },
          }),
        ),
      ).toBe("invalid_params");
    } finally {
      registry.remove(CP_ID);
    }
  });
});
