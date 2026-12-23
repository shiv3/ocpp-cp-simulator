import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  snapshotToFullCp,
  snapshotToRegistryCpWire,
  snapshotToWireStatus,
} from "../rpc/wireSnapshot";

let warnings: string[] = [];
const realWarn = console.warn;
beforeEach(() => {
  warnings = [];
  console.warn = (...a: unknown[]) => void warnings.push(a.join(" "));
});
afterEach(() => {
  console.warn = realWarn;
});

const connector = (over: Record<string, unknown> = {}) => ({
  id: 1,
  status: "Available",
  availability: "Operative",
  meterValue: 0,
  transactionId: null,
  soc: null,
  mode: "manual",
  autoResetToAvailable: true,
  autoMeterValueConfig: null,
  evSettings: null,
  chargingProfile: null,
  chargingProfiles: [],
  transactionStartTime: null,
  transactionTagId: null,
  transactionBatteryCapacityKwh: null,
  evConnection: "unplugged",
  ...over,
});

const snapshot = (over: Record<string, unknown> = {}) =>
  ({
    id: "CP1",
    status: "Available",
    error: "",
    connectors: [connector()],
    heartbeat: { intervalSeconds: 30, lastSentAt: null },
    networkSim: null,
    config: {
      wsUrl: "ws://csms/ocpp",
      connectors: 1,
      vendor: "V",
      model: "M",
      basicAuth: { username: "u", password: "hunter2" },
      bootNotification: null,
    },
    ...over,
  }) as never;

describe("snapshotToFullCp", () => {
  test("a snapshot with a config is passed through", () => {
    const s = snapshot();
    const full = snapshotToFullCp(s);
    expect(full.id).toBe("CP1");
    expect(full.config).toBe((s as { config: unknown }).config as never);
    expect(warnings).toEqual([]);
  });

  test("a snapshot without a config gets a minimal one and a warning", () => {
    const full = snapshotToFullCp(
      snapshot({
        config: undefined,
        connectors: [connector(), connector({ id: 2 })],
      }),
    );
    expect(full.config).toEqual({
      wsUrl: "",
      connectors: 2,
      vendor: "",
      model: "",
      basicAuth: null,
      bootNotification: null,
    } as never);
    expect(warnings[0]).toContain(
      "CP snapshot missing config, using fallback: CP1",
    );
  });
});

describe("snapshotToRegistryCpWire", () => {
  test("is the list item of the charge point", () => {
    const item = snapshotToRegistryCpWire(snapshot());
    expect(item).toMatchObject({ cpId: "CP1", status: "Available" });
  });

  test("never carries the basic auth password", () => {
    const item = snapshotToRegistryCpWire(snapshot());
    expect(JSON.stringify(item)).not.toContain("hunter2");
  });

  test("a snapshot without a config still gives an item", () => {
    const item = snapshotToRegistryCpWire(snapshot({ config: undefined }));
    expect(item.cpId).toBe("CP1");
  });
});

describe("snapshotToWireStatus", () => {
  test("keeps the id, the status and the connectors in order", () => {
    const wire = snapshotToWireStatus(
      snapshot({
        connectors: [
          connector({ id: 1 }),
          connector({ id: 2, status: "Charging" }),
        ],
      }),
    );
    expect(wire.id).toBe("CP1");
    expect(wire.connectors.map((c) => [c.id, c.status])).toEqual([
      [1, "Available"],
      [2, "Charging"],
    ]);
  });

  test("a transaction start time as a Date is an ISO string, a string stays, null stays", () => {
    const wire = snapshotToWireStatus(
      snapshot({
        connectors: [
          connector({
            id: 1,
            transactionStartTime: new Date("2026-12-24T00:00:00.000Z"),
          }),
          connector({
            id: 2,
            transactionStartTime: "2026-12-24T01:00:00.000Z",
          }),
          connector({ id: 3, transactionStartTime: null }),
        ],
      }),
    );
    expect(wire.connectors.map((c) => c.transactionStartTime)).toEqual([
      "2026-12-24T00:00:00.000Z",
      "2026-12-24T01:00:00.000Z",
      null,
    ]);
  });

  test("never carries the basic auth password", () => {
    expect(JSON.stringify(snapshotToWireStatus(snapshot()))).not.toContain(
      "hunter2",
    );
  });

  test("charging profiles are carried as a list", () => {
    const wire = snapshotToWireStatus(
      snapshot({
        connectors: [
          connector({ chargingProfiles: [{ chargingProfileId: 1 }] }),
        ],
      }),
    );
    expect(wire.connectors[0].chargingProfiles).toEqual([
      { chargingProfileId: 1 },
    ]);
  });

  test("the heartbeat and the error are carried", () => {
    const wire = snapshotToWireStatus(
      snapshot({
        error: "boom",
        heartbeat: { intervalSeconds: 5, lastSentAt: "t" },
      }),
    );
    expect(wire.error).toBe("boom");
    expect(wire.heartbeat).toEqual({ intervalSeconds: 5, lastSentAt: "t" });
  });
});
