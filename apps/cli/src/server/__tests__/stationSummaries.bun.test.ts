/* eslint-disable @typescript-eslint/no-explicit-any -- test ack/event payloads */
import { afterEach, describe, expect, it } from "bun:test";
import type { Socket } from "socket.io-client";

import { OCPPStatus } from "@ocpp-cp-simulator/core/cp/domain/types/OcppTypes";
import {
  processSteppedTime,
  setProcessSteppedTime,
  setProcessTimeScale,
} from "../../timeScale";
import type { ChargePointInitOptions } from "../../types";
import {
  connectTestClient,
  startTestServer,
  type TestServer,
} from "./socketHarness";

const servers: TestServer[] = [];

afterEach(async () => {
  while (servers.length > 0) await servers.pop()?.close();
  setProcessTimeScale(1);
});

async function serverWith(
  count: number,
  init: Partial<ChargePointInitOptions> = {},
): Promise<TestServer> {
  const server = await startTestServer();
  servers.push(server);
  for (let i = 1; i <= count; i++) {
    server.registry.create(
      {
        cpId: `cp-${i}`,
        wsUrl: "ws://user:secret@example.test/ocpp",
        connectors: 1,
        vendor: "Vendor",
        model: "Model",
        basicAuth: null,
        ...init,
      },
      { seedDefault: false },
    );
  }
  return server;
}

async function subscribe(socket: Socket, params: object): Promise<any> {
  const ack = await socket
    .timeout(2_000)
    .emitWithAck("rpc", { method: "events.subscribe", params });
  expect(ack.ok).toBe(true);
  return ack.result;
}

function listen(socket: Socket): any[] {
  const events: any[] = [];
  socket.on("event", (event) => events.push(event));
  return events;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('the scope "summaries"', () => {
  it("answers with every station and no configuration", async () => {
    const server = await serverWith(3);
    const socket = await connectTestClient(server);
    try {
      const { snapshot } = await subscribe(socket, { scope: "summaries" });
      expect(snapshot.cps).toEqual([]);
      expect(snapshot.perCp).toEqual({});
      expect(snapshot.summaries.map((s: any) => s.cpId)).toEqual([
        "cp-1",
        "cp-2",
        "cp-3",
      ]);
      expect(snapshot.summaries[0]).toEqual({
        cpId: "cp-1",
        status: "Unavailable",
        connected: false,
        error: "",
        heartbeat: { intervalSeconds: 0, lastSentAt: null },
        connectors: [
          {
            id: 1,
            status: "Unavailable",
            meterValue: 0,
            soc: null,
            transactionId: null,
          },
        ],
      });
      expect(JSON.stringify(snapshot)).not.toContain("example.test");
    } finally {
      socket.disconnect();
    }
  });

  it("puts many events of many stations in one message, and nothing else", async () => {
    const server = await serverWith(3);
    const socket = await connectTestClient(server);
    try {
      await subscribe(socket, { scope: "summaries" });
      const events = listen(socket);
      for (const id of ["cp-1", "cp-2"]) {
        for (let i = 1; i <= 50; i++) {
          server.registry.get(id)!.setMeterValue(1, i);
        }
      }
      await sleep(600);
      expect(events.map((e) => e.kind)).toEqual(["summaries"]);
      expect(
        events[0].changed.map((s: any) => [s.cpId, s.connectors[0].meterValue]),
      ).toEqual([
        ["cp-1", 50],
        ["cp-2", 50],
      ]);
    } finally {
      socket.disconnect();
    }
  });

  it("sends a station again that goes back to what was sent before the subscriber came", async () => {
    const server = await serverWith(1);
    const service = server.registry.get("cp-1")!;
    const first = await connectTestClient(server);
    const second = await connectTestClient(server);
    try {
      await subscribe(first, { scope: "summaries" });
      service.setMeterValue(1, 1);
      await sleep(400);
      service.setMeterValue(1, 2);
      const { snapshot } = await subscribe(second, { scope: "summaries" });
      expect(snapshot.summaries[0].connectors[0].meterValue).toBe(2);
      const events = listen(second);
      service.setMeterValue(1, 1);
      await sleep(400);
      expect(events.at(-1).changed[0].connectors[0].meterValue).toBe(1);
    } finally {
      first.disconnect();
      second.disconnect();
    }
  });

  it("shows a session's start, its status and its end with the last register at once", async () => {
    setProcessSteppedTime(Date.parse("2031-02-03T04:00:00Z"));
    const server = await serverWith(1, {
      chargerCapabilities: {
        connectors: [
          {
            connectorId: 1,
            maxDeliveryPowerW: 50_000,
            meter: { energyFromPower: true },
          },
        ],
      },
    });
    const service = server.registry.get("cp-1")!;
    const station = service.chargePoint;
    // Nothing answers: the station holds its session offline.
    station.configuration.applyChange("AllowOfflineTxForUnknownId", "true");
    service.setEVSettings(1, {
      batteryCapacityKwh: 60,
      maxChargingPowerKw: 50,
      initialSoc: 20,
      targetSoc: 100,
      vehicleBehavior: { preset: "target-soc" },
    } as never);
    const connector = station.getConnector(1)!;
    const socket = await connectTestClient(server);
    // Every wait is well below the two seconds of the registers.
    const last = async (events: any[]) => {
      await sleep(400);
      return events.at(-1).changed[0].connectors[0];
    };
    try {
      await subscribe(socket, { scope: "summaries" });
      const events = listen(socket);
      station.evPlugIn(1);
      await station.startTransaction("TAG", 1);
      station.updateConnectorStatus(1, OCPPStatus.Charging);
      expect(await last(events)).toMatchObject({
        status: "Charging",
        transactionId: connector.transaction!.id,
      });

      station.updateConnectorStatus(1, OCPPStatus.SuspendedEV);
      expect((await last(events)).status).toBe("SuspendedEV");
      station.updateConnectorStatus(1, OCPPStatus.Charging);
      expect((await last(events)).status).toBe("Charging");

      await processSteppedTime()!.advance({ by: 600_000 });
      service.stopTransaction(1);
      const ended = await last(events);
      expect(ended.transactionId).toBeNull();
      expect(ended.meterValue).toBeGreaterThan(1_000);
      expect(ended).toMatchObject({
        meterValue: connector.meterValue,
        soc: connector.soc,
        status: connector.status,
      });
    } finally {
      socket.disconnect();
    }
  });

  it("tells about a station that was added", async () => {
    const server = await serverWith(0);
    const socket = await connectTestClient(server);
    try {
      await subscribe(socket, { scope: "summaries" });
      const events = listen(socket);
      server.registry.create(
        {
          cpId: "late",
          wsUrl: "ws://example.test/ocpp",
          connectors: 1,
          vendor: "Vendor",
          model: "Model",
          basicAuth: null,
        },
        { seedDefault: false },
      );
      server.registry
        .get("late")!
        .updateConnectorStatus(1, OCPPStatus.Faulted, {
          allowInvalidTransition: true,
        });
      await sleep(400);
      expect(events.at(-1).changed[0]).toMatchObject({
        cpId: "late",
        connectors: [{ id: 1, status: "Faulted" }],
      });
    } finally {
      socket.disconnect();
    }
  });
});

describe('events.subscribe with snapshot: "scope"', () => {
  it("answers with what the scope is about; without it with every station, as before", async () => {
    const server = await serverWith(3);
    const socket = await connectTestClient(server);
    const ids = (result: any) => [
      result.snapshot.cps.map((cp: any) => cp.cpId),
      Object.keys(result.snapshot.perCp),
    ];
    const all = ["cp-1", "cp-2", "cp-3"];
    try {
      const scoped = { snapshot: "scope" };
      expect(ids(await subscribe(socket, { scope: "cp-2" }))).toEqual([
        all,
        ["cp-2"],
      ]);
      expect(
        ids(await subscribe(socket, { scope: "cp-2", ...scoped })),
      ).toEqual([["cp-2"], ["cp-2"]]);
      expect(ids(await subscribe(socket, { scope: "registry" }))).toEqual([
        all,
        all,
      ]);
      expect(
        ids(await subscribe(socket, { scope: "registry", ...scoped })),
      ).toEqual([all, []]);
      expect(ids(await subscribe(socket, { scope: "config" }))).toEqual([
        all,
        [],
      ]);
      expect(
        ids(await subscribe(socket, { scope: "config", ...scoped })),
      ).toEqual([[], []]);
    } finally {
      socket.disconnect();
    }
  });
});
