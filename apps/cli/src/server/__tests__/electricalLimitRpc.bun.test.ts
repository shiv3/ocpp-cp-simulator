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
        connectors: Array<{
          connectorId: number;
          externalCapW: number | null;
          boundW: number | null;
          limitedBy: string;
        }>;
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

  it("electrical.snapshot reads every term from the operating point", async () => {
    const { deps, registry } = setup();
    try {
      registry.get(CP_ID)!.chargePoint.getConnector(1)!.evSettings = {
        ...registry.get(CP_ID)!.chargePoint.getConnector(1)!.evSettings,
        maxChargingPowerKw: 11,
        currentType: "AC",
        voltageV: 230,
        phases: 3,
        powerFactor: 1,
      };
      await runRpc(deps, {
        method: "update_connector_status",
        cpId: CP_ID,
        params: { connector: 1, status: "Charging" },
      });
      await runRpc(deps, {
        method: "electrical.limit.set",
        params: {
          cpId: CP_ID,
          connectorId: 1,
          source: "ems",
          maxCurrentA: 8,
        },
      });
      const snap = (await runRpc(deps, {
        method: "electrical.snapshot",
        params: { cpId: CP_ID, connectorId: 1 },
      })) as {
        version: number;
        connectors: Array<Record<string, unknown>>;
      };
      expect(snap.version).toBe(1);
      // 8 A x 230 V x 3 phases x 1 = 5 520 W, below the 11 kW vehicle.
      expect(snap.connectors).toHaveLength(1);
      expect(snap.connectors[0]).toMatchObject({
        connectorId: 1,
        ocppStatus: "Charging",
        state: "charging",
        requestedW: null,
        deliveredW: 5520,
        gridInputW: 5520,
        phases: 3,
        voltageV: 230,
        bounds: {
          scheduleW: null,
          chargerW: null,
          externalW: 5520,
          vehicleW: 11000,
        },
        limitedBy: "external",
      });
      expect(snap.connectors[0].currentA as number).toBeCloseTo(8, 9);
      expect(
        (snap.connectors[0].limits as Array<{ source: string }>).map(
          (l) => l.source,
        ),
      ).toEqual(["ems"]);
    } finally {
      registry.remove(CP_ID);
    }
  });

  it("onExpiry: a lease that runs out leaves its fallback cap", async () => {
    const { deps, registry, events } = setup();
    try {
      await runRpc(deps, {
        method: "electrical.limit.set",
        params: {
          cpId: CP_ID,
          connectorId: 1,
          source: "ems",
          maxPowerW: 7000,
          ttlMs: 30,
          onExpiry: { maxPowerW: 2000 },
        },
      });
      await new Promise((resolve) => setTimeout(resolve, 150));
      const got = (await runRpc(deps, {
        method: "electrical.limit.get",
        params: { cpId: CP_ID, connectorId: 1 },
      })) as {
        limits: Array<Record<string, unknown>>;
        connectors: Array<{ externalCapW: number | null }>;
      };
      expect(got.limits).toHaveLength(1);
      expect(got.limits[0]).toMatchObject({
        maxPowerW: 2000,
        validUntil: null,
        fallback: true,
      });
      expect(got.connectors[0].externalCapW).toBe(2000);
      expect(
        events.map((e) => {
          const d = e.data as { reason: string; externalCapW: number | null };
          return [d.reason, d.externalCapW];
        }),
      ).toEqual([
        ["set", 7000],
        ["expire", 2000],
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

  it("carries the OCPP 2.x limitSource and gridCritical; CSO is refused (K11.FR.05)", async () => {
    const { deps, registry } = setup();
    try {
      const set = await runRpc(deps, {
        method: "electrical.limit.set",
        params: {
          cpId: CP_ID,
          connectorId: 1,
          source: "dso",
          maxPowerW: 4000,
          limitSource: "SO",
          gridCritical: true,
        },
      });
      expect(set).toMatchObject({
        limit: { source: "dso", limitSource: "SO", gridCritical: true },
      });
      expect(
        await rpcError(
          runRpc(deps, {
            method: "electrical.limit.set",
            params: {
              cpId: CP_ID,
              connectorId: 1,
              source: "cso",
              maxPowerW: 4000,
              limitSource: "CSO",
            },
          }),
        ),
      ).toBe("invalid_params");
    } finally {
      registry.remove(CP_ID);
    }
  });
});
