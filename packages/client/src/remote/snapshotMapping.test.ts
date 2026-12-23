import { describe, expect, it } from "vitest";
import {
  cpListItemToSnapshot,
  emptyConnectorSnapshot,
  snapshotToEvents,
  toChargePointSnapshot,
  toConnectorSnapshot,
  toSnapshotConfig,
} from "./snapshotMapping";

describe("emptyConnectorSnapshot", () => {
  it("is an Unavailable, idle connector with the given id", () => {
    expect(emptyConnectorSnapshot(3)).toMatchObject({
      id: 3,
      status: "Unavailable",
      availability: "Operative",
      meterValue: 0,
      transactionId: null,
      soc: null,
      mode: "manual",
      autoResetToAvailable: true,
      chargingProfiles: [],
    });
  });
});

describe("toConnectorSnapshot", () => {
  const wire = {
    id: 1,
    status: "Charging",
    availability: "Operative",
    meterValue: 100,
    transactionId: 5,
  };
  it("fills absent optional fields with their defaults", () => {
    const c = toConnectorSnapshot(wire as never);
    expect(c).toMatchObject({
      soc: null,
      mode: "manual",
      autoResetToAvailable: true,
      autoMeterValueConfig: null,
      evSettings: null,
      chargingProfile: null,
      transactionStartTime: null,
      transactionTagId: null,
      transactionBatteryCapacityKwh: null,
    });
  });
  it("keeps present values, including a false auto-reset and soc 0", () => {
    const c = toConnectorSnapshot({
      ...wire,
      soc: 0,
      mode: "auto",
      autoResetToAvailable: false,
      transactionTagId: "TAG",
      transactionBatteryCapacityKwh: 60,
    } as never);
    expect(c).toMatchObject({
      soc: 0,
      mode: "auto",
      autoResetToAvailable: false,
      transactionTagId: "TAG",
      transactionBatteryCapacityKwh: 60,
    });
  });
  it("turns the transaction start into a Date, and an empty one into null", () => {
    const c = toConnectorSnapshot({
      ...wire,
      transactionStartTime: "2026-12-24T00:00:00.000Z",
    } as never);
    expect(c.transactionStartTime).toBeInstanceOf(Date);
    expect(c.transactionStartTime?.toISOString()).toBe(
      "2026-12-24T00:00:00.000Z",
    );
    expect(
      toConnectorSnapshot({ ...wire, transactionStartTime: "" } as never)
        .transactionStartTime,
    ).toBeNull();
  });
});

describe("toChargePointSnapshot", () => {
  it("defaults the error to empty, connectors to none and omits heartbeat, modem and config", () => {
    const s = toChargePointSnapshot({
      id: "CP1",
      status: "Available",
    } as never);
    expect(s).toMatchObject({ id: "CP1", status: "Available", error: "" });
    expect(s.connectors).toEqual([]);
    expect(s.heartbeat).toBeUndefined();
    expect(s.config).toBeUndefined();
    expect(s.networkSim).toBeNull();
    expect(s).not.toHaveProperty("modem");
  });
  it("copies the heartbeat and the modem when present", () => {
    const s = toChargePointSnapshot({
      id: "CP1",
      status: "Available",
      heartbeat: { intervalSeconds: 60, lastSentAt: null },
      modem: { present: true },
    } as never);
    expect(s.heartbeat).toEqual({ intervalSeconds: 60, lastSentAt: null });
    expect(s).toHaveProperty("modem");
  });
});

describe("toSnapshotConfig", () => {
  const base = { wsUrl: "ws://h/ocpp", connectors: 2 } as never;
  it("never carries a password: Basic Auth keeps the user name with an empty password", () => {
    const config = toSnapshotConfig({
      ...(base as object),
      basicAuth: { username: "u" },
    } as never);
    expect(config?.basicAuth).toEqual({ username: "u", password: "" });
    expect(JSON.stringify(config)).not.toContain("secret");
  });
  it("a missing Basic Auth is null and a missing boot notification is null", () => {
    const config = toSnapshotConfig(base);
    expect(config?.basicAuth).toBeNull();
    expect(config?.bootNotification).toBeNull();
  });
  it("adds transport, behaviors and behaviorParams only when the wire has them", () => {
    const bare = toSnapshotConfig(base) as Record<string, unknown>;
    expect(bare).not.toHaveProperty("transport");
    expect(bare).not.toHaveProperty("behaviors");
    expect(bare).not.toHaveProperty("behaviorParams");
    const full = toSnapshotConfig({
      ...(base as object),
      transport: { reconnect: { maxAttempts: 3 } },
      behaviors: ["a"],
      behaviorParams: { a: { x: 1 } },
    } as never) as Record<string, unknown>;
    expect(full.transport).toEqual({ reconnect: { maxAttempts: 3 } });
    expect(full.behaviors).toEqual(["a"]);
    expect(full.behaviorParams).toEqual({ a: { x: 1 } });
  });
});

describe("cpListItemToSnapshot", () => {
  it("makes one empty connector per count, numbered from 1", () => {
    const s = cpListItemToSnapshot({
      cpId: "CP1",
      status: "Available",
      connectors: 3,
    } as never);
    expect(s.id).toBe("CP1");
    expect(s.connectors.map((c) => c.id)).toEqual([1, 2, 3]);
    expect(s.error).toBe("");
  });
  it("a zero or negative count has no connectors", () => {
    for (const connectors of [0, -2]) {
      expect(
        cpListItemToSnapshot({ cpId: "x", status: "s", connectors } as never)
          .connectors,
      ).toEqual([]);
    }
  });
});

describe("snapshotToEvents", () => {
  const snapshot = (extra: object = {}) =>
    ({
      id: "CP1",
      status: "Available",
      error: "",
      connectors: [],
      ...extra,
    }) as never;
  it("starts with the status; error and heartbeat events only when present", () => {
    expect(snapshotToEvents(snapshot())).toEqual([
      { type: "status", status: "Available" },
    ]);
    const types = snapshotToEvents(
      snapshot({
        error: "boom",
        heartbeat: { intervalSeconds: 30, lastSentAt: "T" },
      }),
    ).map((e) => e.type);
    expect(types).toEqual(["status", "error", "heartbeat"]);
  });
  it("replays every connector fact in a fixed order, optional ones only when set", () => {
    const connector = emptyConnectorSnapshot(1);
    const types = snapshotToEvents(snapshot({ connectors: [connector] })).map(
      (e) => e.type,
    );
    expect(types).toEqual([
      "status",
      "connector-status",
      "connector-availability",
      "connector-meter",
      "connector-transaction",
      "connector-soc",
      "connector-mode",
      "connector-auto-reset-to-available",
      "connector-charging-profile",
      "connector-charging-profiles",
    ]);
    const withExtras = snapshotToEvents(
      snapshot({
        connectors: [
          {
            ...connector,
            autoMeterValueConfig: { x: 1 },
            evSettings: { y: 2 },
          },
        ],
      }),
    ).map((e) => e.type);
    expect(withExtras).toContain("connector-auto-meter");
    expect(withExtras).toContain("connector-ev-settings");
  });
  it("the replayed connector-status has the status as its previous status too", () => {
    const events = snapshotToEvents(
      snapshot({
        connectors: [{ ...emptyConnectorSnapshot(2), status: "Charging" }],
      }),
    );
    expect(events[1]).toEqual({
      type: "connector-status",
      connectorId: 2,
      status: "Charging",
      previousStatus: "Charging",
    });
  });
  it("hands out a copy of the profiles list", () => {
    const profiles = [{ id: 1 }];
    const events = snapshotToEvents(
      snapshot({
        connectors: [
          { ...emptyConnectorSnapshot(1), chargingProfiles: profiles },
        ],
      }),
    );
    const replayed = events.find(
      (e) => e.type === "connector-charging-profiles",
    ) as {
      profiles: unknown[];
    };
    expect(replayed.profiles).toEqual(profiles);
    expect(replayed.profiles).not.toBe(profiles);
  });
});
