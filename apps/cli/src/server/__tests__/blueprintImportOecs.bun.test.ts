/* eslint-disable @typescript-eslint/no-explicit-any -- ack payloads are loosely typed in tests */
import { afterEach, describe, expect, it } from "bun:test";
import type { Socket } from "socket.io-client";

import type { ChargePoint } from "@ocpp-cp-simulator/core/cp/domain/charge-point/ChargePoint";
import {
  acWallbox,
  dcTwin,
} from "@ocpp-cp-simulator/core/utils/blueprints/oecs/__tests__/handmadeOecs";
import { BlueprintRepository } from "@ocpp-cp-simulator/core/cp/infrastructure/persistence/BlueprintRepository";
import type { CLIChargePointService } from "../../service";
import {
  connectTestClient,
  startTestServer,
  type TestServer,
} from "./socketHarness";

/** `blueprint.import_oecs` (#331) over the control plane. */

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

async function connected(): Promise<{ server: TestServer; socket: Socket }> {
  const server = await startTestServer();
  servers.push(server);
  return { server, socket: await connectTestClient(server) };
}

describe("blueprint.import_oecs (#331)", () => {
  it("converts, stores and instantiates; the report says what was left out", async () => {
    const { server, socket } = await connected();
    try {
      const ack = await rpc(socket, "blueprint.import_oecs", {
        document: JSON.stringify(dcTwin()),
      });
      expect(ack.ok).toBe(true);
      expect(ack.result).toMatchObject({
        id: "rapidtest-rt-120-ocpp-2.0.1",
        replaced: false,
        warnings: [],
      });
      expect(ack.result.unmapped).toContain("/hardware/connectors/0/type");

      const list = await rpc(socket, "blueprint.list", {});
      expect(
        list.result.some((b: any) => b.id === "rapidtest-rt-120-ocpp-2.0.1"),
      ).toBe(true);

      const created = await rpc(socket, "cp.create_many", {
        blueprintId: "rapidtest-rt-120-ocpp-2.0.1",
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

  it("refuses a re-import of the same id unless told to overwrite", async () => {
    const { socket } = await connected();
    try {
      const params = { document: JSON.stringify(acWallbox()), id: "box" };
      expect((await rpc(socket, "blueprint.import_oecs", params)).ok).toBe(
        true,
      );
      const again = await rpc(socket, "blueprint.import_oecs", params);
      expect(again.ok).toBe(false);
      expect(again.error.code).toBe("invalid_params");
      expect(again.error.message).toMatch(/already stored/);
      const forced = await rpc(socket, "blueprint.import_oecs", {
        ...params,
        overwrite: true,
      });
      expect(forced.ok).toBe(true);
      expect(forced.result.replaced).toBe(true);
    } finally {
      socket.disconnect();
    }
  });

  it("refuses invalid JSON, an unconvertible document, an ambiguous version and a built-in id", async () => {
    const { socket } = await connected();
    try {
      const bad = await rpc(socket, "blueprint.import_oecs", {
        document: "{",
      });
      expect(bad.error.code).toBe("invalid_params");

      const old = await rpc(socket, "blueprint.import_oecs", {
        document: JSON.stringify({ ...acWallbox(), version: "1.0.0" }),
      });
      expect(old.error.message).toMatch(/\/version: OECS version "1.0.0"/);

      const twoVersions = acWallbox();
      (twoVersions.software as { protocols: unknown[] }).protocols.push({
        name: "OCPP",
        version: "2.0.1",
        transport: ["websocket/json"],
      });
      const ambiguous = await rpc(socket, "blueprint.import_oecs", {
        document: JSON.stringify(twoVersions),
      });
      expect(ambiguous.error.message).toMatch(
        /candidates: OCPP-1.6J, OCPP-2.0.1/,
      );

      const builtIn = await rpc(socket, "blueprint.import_oecs", {
        document: JSON.stringify(acWallbox()),
        id: "ac-22kw",
      });
      expect(builtIn.error.message).toMatch(/built-in/);
    } finally {
      socket.disconnect();
    }
  });

  it("refuses an id that comes from a --blueprint file, even with overwrite", async () => {
    const server = await startTestServer({
      blueprints: new BlueprintRepository(null, [
        {
          schemaVersion: 1,
          id: "from-file",
          name: "From file",
          params: { connectors: 1, vendor: "Acme", model: "F1" },
        },
      ]),
    });
    servers.push(server);
    const socket = await connectTestClient(server);
    try {
      for (const overwrite of [undefined, true]) {
        const ack = await rpc(socket, "blueprint.import_oecs", {
          document: JSON.stringify(acWallbox()),
          id: "from-file",
          ...(overwrite ? { overwrite } : {}),
        });
        expect(ack.ok).toBe(false);
        expect(ack.error.code).toBe("invalid_params");
        expect(ack.error.message).toContain("--blueprint file");
      }
    } finally {
      socket.disconnect();
    }
  });
});
