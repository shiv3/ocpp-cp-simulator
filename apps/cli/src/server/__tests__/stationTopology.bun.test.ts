/* eslint-disable @typescript-eslint/no-explicit-any -- ack payloads are loosely typed in tests */
// Runs under `bun test` because it uses the `bun:sqlite` built-in.
import { afterEach, describe, expect, it } from "bun:test";
import type { Socket } from "socket.io-client";

import { CPRegistry } from "../CPRegistry";
import { EventBus } from "../eventBus";
import { BunSqliteDatabase } from "@ocpp-cp-simulator/core/cp/infrastructure/persistence/BunSqliteDatabase";
import type { ChargePoint } from "@ocpp-cp-simulator/core/cp/domain/charge-point/ChargePoint";
import type { CLIChargePointService } from "../../service";
import {
  connectTestClient,
  startTestServer,
  type TestServer,
} from "./socketHarness";

/**
 * #628: `topology` is carried through every boundary: the `cp.create`
 * parameters, the init options, the `charge_points` row (schema v37) and the
 * station.
 */

const servers: TestServer[] = [];

afterEach(async () => {
  while (servers.length > 0) {
    await servers.pop()?.close();
  }
});

const BASE = {
  wsUrl: "ws://127.0.0.1:65534/never",
  connectors: 3,
  vendor: "V",
  model: "M",
  ocppVersion: "OCPP-1.6J",
};

const TOPOLOGY = {
  evses: [
    { connectors: [{ connectorType: "cCCS2" }, {}] },
    { connectors: [{ connectorType: "sType2" }] },
  ],
};

function chargePointOf(svc: CLIChargePointService | undefined): ChargePoint {
  return (svc as unknown as { _chargePoint: ChargePoint })._chargePoint;
}

function emitRpc(socket: Socket, request: unknown): Promise<any> {
  return socket.timeout(2_000).emitWithAck("rpc", request);
}

describe("topology over the control plane (#628)", () => {
  it("cp.create groups the connectors, status shows it, cp.update keeps it", async () => {
    const server = await startTestServer();
    servers.push(server);
    const socket = await connectTestClient(server);
    const evseOfThree = () =>
      chargePointOf(server.registry.get("T1")).topology.evseOf(3);
    try {
      const created = await emitRpc(socket, {
        method: "cp.create",
        params: { cpId: "T1", ...BASE, topology: TOPOLOGY },
      });
      expect(created.ok).toBe(true);
      expect(evseOfThree()).toBe(2);

      const status = await emitRpc(socket, {
        cpId: "T1",
        method: "status",
        params: {},
      });
      expect(status.result.config.topology).toEqual(TOPOLOGY);

      const update = (params: object) =>
        emitRpc(socket, {
          method: "cp.update",
          params: { cpId: "T1", ...BASE, ...params },
        });
      expect((await update({ vendor: "V2" })).ok).toBe(true);
      expect(evseOfThree()).toBe(2);

      // The kept topology does not fit: the station stays as it is.
      const refused = await update({ connectors: 2 });
      expect(refused.error.code).toBe("invalid_params");
      expect(evseOfThree()).toBe(2);
    } finally {
      socket.disconnect();
    }
  });

  it("refuses a topology that is malformed or does not fit", async () => {
    const server = await startTestServer();
    servers.push(server);
    const socket = await connectTestClient(server);
    try {
      for (const topology of [
        { evses: [] },
        { evses: [{ connectors: [] }] },
        { evses: [{ connectors: [{}, {}] }] },
        { evses: [{ connectors: [{ connectorType: "a b" }, {}, {}] }] },
        { evses: [{ connectors: [{}, {}, {}], id: 1 }] },
      ]) {
        const ack = await emitRpc(socket, {
          method: "cp.create",
          params: { cpId: "BAD", ...BASE, topology },
        });
        expect(ack.ok).toBe(false);
        expect(ack.error.code).toBe("invalid_params");
      }
      expect(server.registry.get("BAD")).toBeUndefined();
    } finally {
      socket.disconnect();
    }
  });
});

describe("topology on --state-db (#628)", () => {
  it("survives a restart; a row without a usable one is 1:1", () => {
    const db = BunSqliteDatabase.open(":memory:");
    const registry = new CPRegistry(new EventBus(), db);
    let restored: CPRegistry | null = null;
    try {
      const create = (cpId: string, topology?: typeof TOPOLOGY) =>
        registry.create(
          {
            cpId,
            basicAuth: null,
            ...BASE,
            ...(topology ? { topology } : {}),
          },
          { seedDefault: false },
        );
      create("T-two", TOPOLOGY);
      create("T-one");
      create("T-junk");
      registry.shutdownAll();
      db.run("UPDATE charge_points SET topology = ? WHERE cp_id = ?", [
        '{"evses":[{"connectors":[{}]}]}',
        "T-junk",
      ]);
      restored = new CPRegistry(new EventBus(), db);
      restored.restoreFromDatabase({ connect: false });
      const evse = (id: string) =>
        chargePointOf(restored!.get(id)).topology.evseOf(3);
      expect(evse("T-two")).toBe(2);
      expect(evse("T-one")).toBe(3);
      expect(evse("T-junk")).toBe(3);
      expect(restored.get("T-one")?.getInit().topology).toBeUndefined();
    } finally {
      registry.shutdownAll();
      restored?.shutdownAll();
      db.close();
    }
  });
});
