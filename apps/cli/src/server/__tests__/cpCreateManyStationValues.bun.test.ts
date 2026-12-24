/* eslint-disable @typescript-eslint/no-explicit-any -- test ack payloads */
import { afterEach, describe, expect, it } from "bun:test";
import type { Socket } from "socket.io-client";

import {
  connectTestClient,
  startTestServer,
  type TestServer,
} from "./socketHarness";
import { NetworkSimManager } from "../NetworkSimManager";
import { checkStationRows, expandStationParams } from "../rpc/stationFields";

const servers: TestServer[] = [];

afterEach(async () => {
  while (servers.length > 0) await servers.pop()?.close();
});

async function start(): Promise<TestServer> {
  const server = await startTestServer();
  servers.push(server);
  server.registry.setNetworkSimManager(
    new NetworkSimManager(null, {
      listLiveWsCpIds: () => server.registry.liveWsCpIds(),
      applyToCp: () => {},
      triggerCpDisconnect: () => ({ ok: false, error: "sim_disabled" }),
    }),
  );
  return server;
}

function rpc(socket: Socket, method: string, params: unknown): Promise<any> {
  return new Promise((resolve) =>
    socket.emit("rpc", { method, params }, resolve),
  );
}

describe("expandStationParams", () => {
  const params = {
    wsUrl: "ws://csms/{v:tenant}/",
    vendor: "V{n}",
    model: "M",
    authorizationKey: "key-{n:03}-{v:pw}",
    basicAuth: { username: "u{n}", password: "{v:pw}" },
    bootNotification: {
      chargePointSerialNumber: "SN{n:04}",
      meterSerialNumber: "{v:meter}",
      firmwareVersion: "1.0",
    },
    connectors: 2,
  };
  const row = { tenant: "t1", pw: "p4ss", meter: "MS-1" };

  it("expands every field kind", () => {
    const out = expandStationParams(params, 7, 0, {
      enabled: true,
      rows: [row],
    });
    expect(out.wsUrl).toBe("ws://csms/t1/");
    expect(out.vendor).toBe("V7");
    expect(out.model).toBe("M");
    expect(out.authorizationKey).toBe("key-007-p4ss");
    expect(out.basicAuth).toEqual({ username: "u7", password: "p4ss" });
    expect(out.bootNotification).toEqual({
      chargePointSerialNumber: "SN0007",
      meterSerialNumber: "MS-1",
      firmwareVersion: "1.0",
    });
    expect(out.connectors).toBe(2);
  });

  it("passes everything through when disabled", () => {
    expect(expandStationParams(params, 7, 0, { enabled: false })).toBe(params);
  });

  it("names the field, never the value, when a key is missing", () => {
    let message = "";
    try {
      expandStationParams(
        { basicAuth: { username: "u", password: "{v:nope}" } },
        1,
        0,
        { enabled: true, rows: [{ other: "TOPSECRET" }] },
      );
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toContain("basicAuth.password");
    expect(message).not.toContain("TOPSECRET");
  });

  it("rejects an overlong expansion without echoing it", () => {
    let message = "";
    try {
      expandStationParams({ authorizationKey: "{v:big}{v:big}" }, 1, 0, {
        enabled: true,
        rows: [{ big: "x".repeat(40_000) }],
      });
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toContain("authorizationKey expands to more than");
    expect(message).not.toContain("xxxx");
  });

  it("needs a row per station", () => {
    expect(() => checkStationRows(3, [{}, {}])).toThrow(/2 row\(s\) but 3/);
    expect(() => checkStationRows(2, [{}, {}])).not.toThrow();
  });
});

describe("cp.create_many with per-station values", () => {
  const BASE = { wsUrl: "ws://csms.example/ocpp/", connectors: 1 };

  it("gives every station its own credentials, serials and vendor", async () => {
    const server = await start();
    const socket = await connectTestClient(server);
    try {
      const ack = await rpc(socket, "cp.create_many", {
        ...BASE,
        count: 2,
        idPattern: "ST{n:02}",
        vendor: "Acme-{v:batch}",
        authorizationKey: "AK-{n}-{v:key}",
        securityProfile: 1,
        bootNotification: {
          chargePointSerialNumber: "SN-{n:03}",
          meterSerialNumber: "{v:meter}",
        },
        stationValues: [
          { batch: "a", key: "k1", meter: "M1" },
          { batch: "b", key: "k2", meter: "M2" },
        ],
      });
      expect(ack.ok).toBe(true);
      expect(ack.result.created).toEqual(["ST01", "ST02"]);
      const init = (id: string) => server.registry.get(id)?.getInit() as any;
      expect(init("ST01").vendor).toBe("Acme-a");
      expect(init("ST02").authorizationKey).toBe("AK-2-k2");
      expect(init("ST02").bootNotification).toEqual({
        chargePointSerialNumber: "SN-002",
        meterSerialNumber: "M2",
      });
      // The control-plane answer carries no secret.
      expect(JSON.stringify(ack)).not.toContain("AK-");
    } finally {
      socket.disconnect();
    }
  });

  it("refuses too few rows before creating anything", async () => {
    const server = await start();
    const socket = await connectTestClient(server);
    try {
      const ack = await rpc(socket, "cp.create_many", {
        ...BASE,
        count: 3,
        idPattern: "R{n}",
        stationValues: [{ a: "1" }],
      });
      expect(ack.ok).toBe(false);
      expect(ack.error.code).toBe("invalid_params");
      const list = await rpc(socket, "cp.list", {});
      expect(list.result).toEqual([]);
    } finally {
      socket.disconnect();
    }
  });

  it("refuses a missing key without leaking row values", async () => {
    const server = await start();
    const socket = await connectTestClient(server);
    try {
      const ack = await rpc(socket, "cp.create_many", {
        ...BASE,
        count: 1,
        idPattern: "M{n}",
        authorizationKey: "{v:absent}",
        stationValues: [{ other: "TOPSECRET" }],
      });
      expect(ack.ok).toBe(false);
      expect(JSON.stringify(ack)).not.toContain("TOPSECRET");
      expect((await rpc(socket, "cp.list", {})).result).toEqual([]);
    } finally {
      socket.disconnect();
    }
  });

  it("keeps a literal {n} when neither stationValues nor the flag is given", async () => {
    const server = await start();
    const socket = await connectTestClient(server);
    try {
      await rpc(socket, "cp.create_many", {
        ...BASE,
        count: 1,
        idPattern: "L{n}",
        vendor: "V{n}",
      });
      expect((server.registry.get("L1")?.getInit() as any).vendor).toBe("V{n}");
    } finally {
      socket.disconnect();
    }
  });
});

describe("fleet.create range member with stationValues", () => {
  it("expands per station and refuses too few rows with no side effect", async () => {
    const server = await start();
    const socket = await connectTestClient(server);
    try {
      const member = (rows: Array<Record<string, string>>) => ({
        id: "t",
        name: "t",
        groups: [
          {
            name: "g",
            members: [
              {
                idPattern: "F{n:02}",
                count: 2,
                blueprintId: "ac-22kw",
                overrides: { model: "M-{v:m}", vendor: "V{n}" },
                stationValues: rows,
              },
            ],
          },
        ],
      });
      await rpc(socket, "fleet.template.save", {
        template: member([{ m: "x" }]),
      });
      const bad = await rpc(socket, "fleet.create", {
        templateId: "t",
        wsUrl: "ws://csms.example/ocpp/",
      });
      expect(bad.ok).toBe(false);
      expect(bad.error.code).toBe("invalid_params");
      expect((await rpc(socket, "cp.list", {})).result).toEqual([]);

      await rpc(socket, "fleet.template.save", {
        template: member([{ m: "x" }, { m: "y" }]),
      });
      const ok = await rpc(socket, "fleet.create", {
        templateId: "t",
        wsUrl: "ws://csms.example/ocpp/",
      });
      expect(ok.result.created).toEqual(["F01", "F02"]);
      expect((server.registry.get("F02")?.getInit() as any).model).toBe("M-y");
      expect((server.registry.get("F02")?.getInit() as any).vendor).toBe("V2");
    } finally {
      socket.disconnect();
    }
  });
});

describe("--station-values file", () => {
  it("reads CSV and JSON and adds the rows to a cp.create_many command", async () => {
    const { mkdtempSync, writeFileSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { readStationValuesFile, withStationValues } =
      await import("../../cli/stationValues");
    const dir = mkdtempSync(join(tmpdir(), "sv-"));
    const csv = join(dir, "rows.csv");
    writeFileSync(csv, 'serial,pw\nS1,"a,b"\nS2,p2\n');
    expect(readStationValuesFile(csv)).toEqual([
      { serial: "S1", pw: "a,b" },
      { serial: "S2", pw: "p2" },
    ]);
    const json = join(dir, "rows.json");
    writeFileSync(json, JSON.stringify([{ a: "1" }]));
    expect(readStationValuesFile(json)).toEqual([{ a: "1" }]);
    const cmd = JSON.parse(
      withStationValues(
        '{"command":"cp.create_many","params":{"count":1}}',
        json,
      ),
    );
    expect(cmd.params).toEqual({ count: 1, stationValues: [{ a: "1" }] });
    expect(() => withStationValues('{"command":"cp.list"}', json)).toThrow();
    writeFileSync(json, JSON.stringify([{ a: 1 }]));
    expect(() => readStationValuesFile(json)).toThrow(/string values/);
  });
});
