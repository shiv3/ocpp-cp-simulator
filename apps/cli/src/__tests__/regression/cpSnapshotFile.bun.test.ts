import { afterEach, describe, expect, it } from "bun:test";
import { RpcFailure } from "@ocpp-cp-simulator/contracts/index";
import { BunSqliteDatabase } from "@ocpp-cp-simulator/core/cp/infrastructure/persistence/BunSqliteDatabase";
import { runMigrations } from "@ocpp-cp-simulator/core/cp/infrastructure/persistence/schema";
import { importSnapshotFile } from "../../server/registry/snapshotFile";
import { CPRegistry } from "../../server/CPRegistry";
import { EventBus } from "../../server/eventBus";
import {
  exportCpSnapshot,
  importCpSnapshot,
} from "../../server/rpc/cpSnapshot";
import type { RuntimeSocketIoDeps } from "../../server/socketServer";
import type { ChargePointInitOptions } from "../../types";

const init = (cpId: string, connectors = 2): ChargePointInitOptions => ({
  cpId,
  wsUrl: "ws://127.0.0.1:65534/never",
  connectors,
  vendor: "v",
  model: "m",
  basicAuth: null,
});

const registries: CPRegistry[] = [];
const setup = (withDatabase = true) => {
  const db = withDatabase ? BunSqliteDatabase.open(":memory:") : null;
  if (db) runMigrations(db);
  const registry = new CPRegistry(new EventBus(), db, {} as never);
  registries.push(registry);
  return { registry, deps: { registry } as unknown as RuntimeSocketIoDeps };
};
afterEach(() => {
  for (const r of registries.splice(0)) {
    for (const id of r.list()) r.remove(id, { notify: false });
  }
});

const refusal = (run: () => unknown): RpcFailure => {
  try {
    run();
  } catch (err) {
    expect(err).toBeInstanceOf(RpcFailure);
    return err as RpcFailure;
  }
  throw new Error("not refused");
};

describe("cp.snapshot.export and cp.snapshot.import", () => {
  it("moves a station's state into another one and brings it up from it", () => {
    const { registry, deps } = setup();
    const source = registry.create(init("src"));
    source.chargePoint.configuration.applyChange("HeartbeatInterval", "123");
    registry.create(init("dst"));

    const { file } = exportCpSnapshot(deps, { cpId: "src" });
    expect(file.kind).toBe("ocpp-cp-simulator.snapshot");
    const report = importCpSnapshot(deps, { cpId: "dst", file });
    expect(report.cpId).toBe("dst");

    // The station is a rebuilt one, up from the imported rows.
    const dst = registry.get("dst")!;
    expect(dst.chargePoint.configuration.get("HeartbeatInterval")?.value).toBe(
      123,
    );
    expect([...registry.list()].sort()).toEqual(["dst", "src"]);
  });

  it("refuses a station that holds state unless asked to replace, each time naming why", () => {
    const { registry, deps } = setup();
    registry
      .create(init("src"))
      .chargePoint.configuration.applyChange("HeartbeatInterval", "123");
    registry.create(init("dst"));
    const { file } = exportCpSnapshot(deps, { cpId: "src" });
    importCpSnapshot(deps, { cpId: "dst", file });
    const before = registry.get("dst");

    const again = refusal(() => importCpSnapshot(deps, { cpId: "dst", file }));
    expect(again.code).toBe("invalid_params");
    expect(again.message).toContain("already holds a stored state");
    expect(registry.get("dst")).toBe(before);

    importCpSnapshot(deps, { cpId: "dst", file, replace: true });
    expect(registry.get("dst")).not.toBe(before);
  });

  it("moves the state between stations with the same EVSEs, and refuses other ones (#628)", () => {
    const { registry, deps } = setup();
    const evses = (...sizes: number[]) => ({
      topology: {
        evses: sizes.map((n) => ({
          connectors: Array.from({ length: n }, () => ({})),
        })),
      },
    });
    registry.create({ ...init("src", 3), ...evses(2, 1) });
    registry.create({ ...init("same", 3), ...evses(2, 1) });
    registry.create({ ...init("other", 3), ...evses(1, 2) });
    registry.create(init("plain", 3));
    const { file } = exportCpSnapshot(deps, { cpId: "src" });
    for (const cpId of ["other", "plain"]) {
      expect(
        refusal(() => importCpSnapshot(deps, { cpId, file })).message,
      ).toContain("EVSEs with connectors (1, 2) (3)");
    }
    expect(importCpSnapshot(deps, { cpId: "same", file }).cpId).toBe("same");
    expect(registry.get("same")!.chargePoint.topology.evseOf(2)).toBe(1);
  });

  it("refuses another topology, another OCPP version and a station that does not exist", () => {
    const { registry, deps } = setup();
    registry.create(init("src"));
    registry.create(init("one", 1));
    registry.create({ ...init("v2", 2), ocppVersion: "OCPP-2.0.1" });
    const { file } = exportCpSnapshot(deps, { cpId: "src" });
    const keep = registry.get("one");

    expect(
      refusal(() => importCpSnapshot(deps, { cpId: "one", file })).message,
    ).toContain("connectors");
    expect(
      refusal(() => importCpSnapshot(deps, { cpId: "v2", file })).message,
    ).toContain("OCPP");
    expect(registry.get("one")).toBe(keep);
    const missing = refusal(() =>
      importCpSnapshot(deps, { cpId: "nobody", file }),
    );
    expect(missing.code).toBe("not_found");
    expect(missing.message).toContain("create the charge point first");
  });

  it("leaves secrets out unless asked, and says so in the report", () => {
    const { registry, deps } = setup();
    const src = registry.create(init("src"));
    src.chargePoint.configuration.applyChange(
      "AuthorizationKey",
      "s3cr3t-key-value",
    );
    registry.create(init("dst"));

    const plain = exportCpSnapshot(deps, { cpId: "src" });
    expect(JSON.stringify(plain)).not.toContain("s3cr3t-key-value");
    const full = exportCpSnapshot(deps, { cpId: "src", includeSecrets: true });
    expect(JSON.stringify(full)).toContain("s3cr3t-key-value");

    const report = importCpSnapshot(deps, { cpId: "dst", file: plain.file });
    expect(report.missingSecrets).toContain("variables.AuthorizationKey");
  });

  it("never imports into a SOAP station, which always counts as online", () => {
    const { registry, deps } = setup();
    registry.create(init("src"));
    registry.create({
      ...init("soap", 2),
      ocppVersion: "OCPP-1.6S",
      wsUrl: "http://127.0.0.1:65534/soap",
      soapCallbackUrl: "http://127.0.0.1:65533/cb",
    });
    const { file } = exportCpSnapshot(deps, { cpId: "src" });
    const before = registry.get("soap");
    const failure = refusal(() =>
      importCpSnapshot(deps, { cpId: "soap", file, replace: true }),
    );
    expect(failure.message).toContain("online");
    expect(registry.get("soap")).toBe(before);
  });

  it("rebuilds the station from its old rows when the write fails", () => {
    const { registry, deps } = setup();
    registry.create(init("src"));
    const dst = registry.create(init("dst"));
    dst.chargePoint.configuration.applyChange("HeartbeatInterval", "77");
    const { file } = exportCpSnapshot(deps, { cpId: "src" });
    const before = registry.get("dst");

    // A database that refuses the writes of the connector rows, as a full
    // disk would, after the importer has cleared the old ones.
    const real = registry.restoreContext().database!;
    const failing = new Proxy(real, {
      get(target, prop, receiver) {
        if (prop !== "run") return Reflect.get(target, prop, receiver);
        return (sql: string, params?: Parameters<typeof target.run>[1]) => {
          if (
            /^\s*(INSERT|UPDATE)/i.test(sql) &&
            sql.includes("connector_runtime")
          )
            throw new Error("disk full");
          return target.run(sql, params);
        };
      },
    });
    const ctx = { ...registry.restoreContext(), database: failing };
    expect(() =>
      importSnapshotFile(ctx, "dst", file, { replace: true }),
    ).toThrow("disk full");

    const rebuilt = registry.get("dst");
    expect(rebuilt).toBeDefined();
    expect(rebuilt).not.toBe(before);
    expect(
      rebuilt!.chargePoint.configuration.get("HeartbeatInterval")?.value,
    ).toBe(77);
  });

  it("answers unavailable without a state database", () => {
    const { registry, deps } = setup(false);
    registry.create(init("src"));
    registry.create(init("dst"));
    const { file } = exportCpSnapshot(deps, { cpId: "src" });
    const failure = refusal(() =>
      importCpSnapshot(deps, { cpId: "dst", file }),
    );
    expect(failure.code).toBe("unavailable");
    expect(failure.message).toContain("--state-db");
  });
});
