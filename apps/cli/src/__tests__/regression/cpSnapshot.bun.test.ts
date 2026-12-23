/* eslint-disable */
import { describe, expect, it } from "bun:test";
import { BunSqliteDatabase } from "@ocpp-cp-simulator/core/cp/infrastructure/persistence/BunSqliteDatabase";
import { runMigrations } from "@ocpp-cp-simulator/core/cp/infrastructure/persistence/schema";
import { EventBus } from "../../server/eventBus";
import { CPRegistry } from "../../server/CPRegistry";
import { createRuntimeDeps, runRpc } from "../../server/socketServer";

const INIT = {
  cpId: "SNAP1",
  wsUrl: "ws://127.0.0.1:65534/never",
  connectors: 2,
  vendor: "v",
  model: "m",
  basicAuth: { username: "SNAP1", password: "s3cret" },
  securityProfile: 1,
  authorizationKey: "keysecret-0123456789",
} as any;

function daemon() {
  const d = BunSqliteDatabase.open(":memory:");
  runMigrations(d);
  const registry = new CPRegistry(new EventBus(), d);
  const deps = createRuntimeDeps({ registry, bus: new EventBus() });
  return { d, registry, deps };
}

describe("cp.snapshot.export / cp.snapshot.restore (#1085)", () => {
  it("exports a station and restores it into a fresh daemon, disconnected, with the same state", async () => {
    const a = daemon();
    a.registry.create(INIT, { seedDefault: false });
    await runRpc(a.deps, {
      method: "cp.config_keys.set",
      params: { cpId: "SNAP1", key: "MeterValueSampleInterval", value: "17" },
    } as any).catch(() => undefined);
    const first = (await runRpc(a.deps, {
      method: "cp.snapshot.export",
      params: { cpId: "SNAP1" },
    })) as { snapshot: Record<string, any> };
    const text = JSON.stringify(first.snapshot);
    expect(text).not.toContain("s3cret");
    expect(text).not.toContain("keysecret");
    expect(first.snapshot.version).toBe(1);

    const b = daemon();
    const wire = JSON.parse(text);
    const res = (await runRpc(b.deps, {
      method: "cp.snapshot.restore",
      params: { snapshot: wire },
    }).catch((e) => e)) as { cpId: string };
    // A profile-1 station is refused without its key (a snapshot has none)...
    expect(res).toMatchObject({ code: "invalid_params" });
    expect(b.registry.list()).toEqual([]);
    expect(b.d.all("SELECT * FROM charge_points")).toHaveLength(0);
    // ...and restored when the caller supplies it.
    const ok = (await runRpc(b.deps, {
      method: "cp.snapshot.restore",
      params: {
        snapshot: wire,
        credentials: {
          authorizationKey: "keysecret-0123456789",
          basicAuth: { username: "SNAP1", password: "s3cret" },
        },
      },
    })) as { cpId: string };
    expect(ok.cpId).toBe("SNAP1");
    const svc = b.registry.get("SNAP1")!;
    expect(svc.chargePoint.isWebSocketConnected).toBe(false);
    expect(svc.chargePoint.connectors.size).toBeGreaterThan(0);
    const second = (await runRpc(b.deps, {
      method: "cp.snapshot.export",
      params: { cpId: "SNAP1" },
    })) as { snapshot: unknown };
    expect(second.snapshot).toEqual(first.snapshot);
    expect(JSON.stringify(second.snapshot)).not.toContain("s3cret");
    a.registry.shutdownAll();
    b.registry.shutdownAll();
  });

  it("refuses an unknown version, an existing id, a missing state db; nothing changes", async () => {
    const a = daemon();
    a.registry.create(INIT, { seedDefault: false });
    const snap = (
      (await runRpc(a.deps, {
        method: "cp.snapshot.export",
        params: { cpId: "SNAP1" },
      })) as any
    ).snapshot;

    const b = daemon();
    await expect(
      runRpc(b.deps, {
        method: "cp.snapshot.restore",
        params: { snapshot: { ...snap, version: 99 } },
      }),
    ).rejects.toMatchObject({ code: "invalid_params" });
    expect(b.registry.list()).toEqual([]);
    expect(b.d.all("SELECT * FROM charge_points")).toHaveLength(0);

    await expect(
      runRpc(a.deps, {
        method: "cp.snapshot.restore",
        params: { snapshot: snap },
      }),
    ).rejects.toMatchObject({ code: "invalid_params" });

    const memoryOnly = createRuntimeDeps({
      registry: new CPRegistry(new EventBus()),
      bus: new EventBus(),
    });
    await expect(
      runRpc(memoryOnly, {
        method: "cp.snapshot.restore",
        params: { snapshot: snap },
      }),
    ).rejects.toMatchObject({ code: "unavailable" });
    a.registry.shutdownAll();
    b.registry.shutdownAll();
  });
});
