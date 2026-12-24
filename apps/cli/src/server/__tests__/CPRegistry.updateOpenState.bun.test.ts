import { afterEach, describe, expect, it } from "bun:test";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

const { BunSqliteDatabase } =
  await import("@ocpp-cp-simulator/core/cp/infrastructure/persistence/BunSqliteDatabase");
const { CPRegistry } = await import("../CPRegistry");
const { EventBus } = await import("../eventBus");

/**
 * A `cp.update` rebuild reads the open state of the old station back as a
 * restart does, when the new station has the shape the rows were written for
 * (same CSMS, connector count and OCPP version) and there is a database: the
 * transaction keeps running with its session, the cable stays plugged in and
 * the connector keeps its status. Otherwise the rebuilt station starts clean
 * and its open sessions are reported interrupted.
 */
const INIT = {
  cpId: "CP-OPEN",
  wsUrl: "ws://127.0.0.1:65534/never",
  connectors: 2,
  vendor: "test",
  model: "test",
  basicAuth: null,
};

const dbPaths: string[] = [];
afterEach(() => {
  for (const path of dbPaths.splice(0)) {
    for (const suffix of ["", "-wal", "-shm"])
      rmSync(path + suffix, { force: true });
  }
});

interface Probe {
  _chargePoint: {
    configuration: { applyChange(key: string, value: string): unknown };
    connectors: Map<
      number,
      {
        status: string;
        evConnection: string;
        transaction: { tagId?: string } | null;
      }
    >;
  };
}

function open(withDatabase: boolean) {
  const path = resolve(
    tmpdir(),
    `test-update-open-${Date.now()}-${Math.random().toString(36).slice(2)}.db`,
  );
  dbPaths.push(path);
  const database = withDatabase ? BunSqliteDatabase.open(path) : null;
  const registry = new CPRegistry(new EventBus(), database);
  const svc = registry.create(INIT, { seedDefault: false });
  const cp = (svc as unknown as Probe)._chargePoint;
  cp.configuration.applyChange("AuthorizeBeforeLocalStart", "false");
  svc.startTransaction(1, "TAG-OPEN");
  svc.evPlugIn(2);
  return { registry, database };
}

const connectors = (svc: unknown) => (svc as Probe)._chargePoint.connectors;

describe("cp.update and the open state of the old station", () => {
  it("keeps the transaction, its session and the cable when the shape is unchanged", () => {
    const { registry, database } = open(true);
    try {
      const before = connectors(registry.get(INIT.cpId)).get(1)!.status;
      const svc = registry.update({ ...INIT, vendor: "test-2" });
      const after = connectors(svc);
      expect(after.get(1)!.transaction?.tagId).toBe("TAG-OPEN");
      expect(after.get(1)!.status).toBe(before);
      expect(after.get(2)!.evConnection).toBe("connected-ready");
      expect(
        registry.chargingSessions.list({ cpId: INIT.cpId }).sessions,
      ).toMatchObject([{ outcome: "active" }]);
    } finally {
      registry.shutdownAll();
      database?.close();
    }
  });

  it("starts clean when the connector count changes", () => {
    const { registry, database } = open(true);
    try {
      const svc = registry.update({ ...INIT, connectors: 3 });
      expect(connectors(svc).get(1)!.transaction).toBeNull();
      expect(connectors(svc).get(2)!.evConnection).toBe("disconnected");
      expect(
        registry.chargingSessions.list({ cpId: INIT.cpId }).sessions,
      ).toMatchObject([{ outcome: "interrupted" }]);
    } finally {
      registry.shutdownAll();
      database?.close();
    }
  });

  it("starts clean when the OCPP version changes", () => {
    const { registry, database } = open(true);
    try {
      const svc = registry.update({ ...INIT, ocppVersion: "OCPP-2.0.1" });
      expect(connectors(svc).get(1)!.transaction).toBeNull();
      expect(
        registry.chargingSessions.list({ cpId: INIT.cpId }).sessions,
      ).toMatchObject([{ outcome: "interrupted" }]);
    } finally {
      registry.shutdownAll();
      database?.close();
    }
  });

  it.each([
    ["wsUrl", { wsUrl: "ws://127.0.0.1:65533/other" }],
    [
      "supervisionUrls",
      {
        supervisionUrls: [
          "ws://127.0.0.1:65534/never",
          "ws://127.0.0.1:65533/other",
        ],
      },
    ],
    ["centralSystemUrl", { centralSystemUrl: "http://127.0.0.1:65533/soap" }],
  ])("starts clean when the CSMS changes (%s)", (_name, change) => {
    const { registry, database } = open(true);
    try {
      const svc = registry.update({ ...INIT, ...change });
      expect(connectors(svc).get(1)!.transaction).toBeNull();
      expect(
        registry.chargingSessions.list({ cpId: INIT.cpId }).sessions,
      ).toMatchObject([{ outcome: "interrupted" }]);
    } finally {
      registry.shutdownAll();
      database?.close();
    }
  });

  it("keeps the state when only the spelling of the URL, the credentials or the vendor change", () => {
    const { registry, database } = open(true);
    try {
      const svc = registry.update({
        ...INIT,
        wsUrl: "WS://127.0.0.1:65534/never",
        vendor: "other",
        basicAuth: { username: "u", password: "p" },
      });
      expect(connectors(svc).get(1)!.transaction?.tagId).toBe("TAG-OPEN");
      expect(
        registry.chargingSessions.list({ cpId: INIT.cpId }).sessions,
      ).toMatchObject([{ outcome: "active" }]);
    } finally {
      registry.shutdownAll();
      database?.close();
    }
  });

  it("starts clean when the EVSE grouping changes", () => {
    const { registry, database } = open(true);
    try {
      const svc = registry.update({
        ...INIT,
        topology: { evses: [{ connectors: [{}, {}] }] },
      });
      expect(connectors(svc).get(1)!.transaction).toBeNull();
      expect(
        registry.chargingSessions.list({ cpId: INIT.cpId }).sessions,
      ).toMatchObject([{ outcome: "interrupted" }]);
    } finally {
      registry.shutdownAll();
      database?.close();
    }
  });

  it("keeps the state when the topology only says what was implied, or changes a connector type", () => {
    const { registry, database } = open(true);
    try {
      // No topology and "every EVSE has one connector" are the same station.
      let svc = registry.update({
        ...INIT,
        topology: { evses: [{ connectors: [{}] }, { connectors: [{}] }] },
      });
      expect(connectors(svc).get(1)!.transaction?.tagId).toBe("TAG-OPEN");
      svc = registry.update({
        ...INIT,
        topology: {
          evses: [
            { connectors: [{ connectorType: "cCCS2" }] },
            { connectors: [{ connectorType: "sType2" }] },
          ],
        },
      });
      expect(connectors(svc).get(1)!.transaction?.tagId).toBe("TAG-OPEN");
      expect(
        registry.chargingSessions.list({ cpId: INIT.cpId }).sessions,
      ).toMatchObject([{ outcome: "active" }]);
    } finally {
      registry.shutdownAll();
      database?.close();
    }
  });

  it("starts clean without a state database", () => {
    const { registry } = open(false);
    try {
      const svc = registry.update({ ...INIT, vendor: "test-2" });
      expect(connectors(svc).get(1)!.transaction).toBeNull();
      expect(
        registry.chargingSessions.list({ cpId: INIT.cpId }).sessions,
      ).toMatchObject([{ outcome: "interrupted" }]);
    } finally {
      registry.shutdownAll();
    }
  });
});
