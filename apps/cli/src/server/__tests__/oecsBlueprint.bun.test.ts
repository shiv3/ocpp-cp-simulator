/* eslint-disable @typescript-eslint/no-explicit-any -- ack payloads are loosely typed in tests */
import { afterEach, describe, expect, it } from "bun:test";
import type { Socket } from "socket.io-client";

import type { ChargePoint } from "@ocpp-cp-simulator/core/cp/domain/charge-point/ChargePoint";
import { blueprintFromOecs } from "@ocpp-cp-simulator/core/utils/blueprints/oecs/blueprintFromOecs";
import { dcTwin } from "@ocpp-cp-simulator/core/utils/blueprints/oecs/__tests__/handmadeOecs";
import type { CLIChargePointService } from "../../service";
import {
  connectTestClient,
  startTestServer,
  type TestServer,
} from "./socketHarness";

/**
 * #331: a blueprint converted from an OECS document is an ordinary blueprint.
 * Saved and instantiated through the control plane, its connector caps reach
 * the runtime connectors; nothing refers back to the document.
 */

const servers: TestServer[] = [];

afterEach(async () => {
  while (servers.length > 0) await servers.pop()?.close();
});

function rpc(socket: Socket, method: string, params: unknown): Promise<any> {
  return socket.timeout(2_000).emitWithAck("rpc", { method, params });
}

function chargePointOf(svc: CLIChargePointService | undefined): ChargePoint {
  return (svc as unknown as { _chargePoint: ChargePoint })._chargePoint;
}

describe("OECS blueprint over the control plane (#331)", () => {
  it("saves and instantiates with the imported hardware", async () => {
    const converted = blueprintFromOecs(dcTwin(), {
      sha256: "b".repeat(64),
      uri: "file:dc.json",
      retrievedAt: "2026-12-24",
    });
    if (!converted.ok) throw new Error(JSON.stringify(converted.errors));

    const server = await startTestServer();
    servers.push(server);
    const socket = await connectTestClient(server);
    try {
      const saved = await rpc(socket, "blueprint.save", {
        blueprint: converted.blueprint,
      });
      expect(saved.ok).toBe(true);
      const created = await rpc(socket, "cp.create_many", {
        blueprintId: converted.blueprint.id,
        wsUrl: "ws://127.0.0.1:65534/never",
        count: 1,
        idPattern: "OECS{n}",
      });
      expect(created.ok).toBe(true);
      const cp = chargePointOf(server.registry.get(created.result.created[0]));
      expect(cp.getConnector(1)?.maxDeliveryPowerW).toBe(120_000);
      expect(cp.getConnector(2)?.maxDeliveryPowerW).toBe(50_000);
    } finally {
      socket.disconnect();
    }
  });
});
