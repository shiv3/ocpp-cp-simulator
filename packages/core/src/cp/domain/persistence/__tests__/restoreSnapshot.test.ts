import { afterEach, describe, expect, it } from "vitest";
import type { ChargePoint } from "../../charge-point/ChargePoint";
import { makeChargePoint } from "../../charge-point/__tests__/chargePointFixtures";
import { availabilityBehavior } from "../../../application/engine/behaviors/availability";
import { restoreSnapshot } from "../restoreSnapshot";
import type { StationChange, StationStore } from "../StationStore";

const stations: ChargePoint[] = [];
afterEach(() => {
  for (const s of stations.splice(0)) s.dispose();
});

/** A store that only records what it is told. */
function recording(): { store: StationStore; changes: StationChange[] } {
  const changes: StationChange[] = [];
  const store = { changed: (c: StationChange) => changes.push(c) };
  return { store: store as unknown as StationStore, changes };
}

const KEY = "correct-horse-battery-staple";

function station(): ChargePoint {
  const cp = makeChargePoint({ connectorCount: 2 });
  stations.push(cp);
  return cp;
}

describe("restoreSnapshot", () => {
  it("writes the rows a running station writes, connectors and all", () => {
    const cp = station();
    cp.configuration.applyChange("HeartbeatInterval", "120");
    cp.getConnector(1)!.meterValue = 900;
    const { store, changes } = recording();
    const report = restoreSnapshot(
      store,
      JSON.parse(JSON.stringify(cp.snapshot())),
      cp.ocppVersion,
    );
    expect(report.missingSecrets).toEqual([]);
    expect(changes).toContainEqual({
      slice: "configuration",
      key: "HeartbeatInterval",
      value: "120",
    });
    const connector = changes.find(
      (c) => c.slice === "connector" && c.connectorId === 1,
    );
    expect(connector).toMatchObject({
      runtime: { meterValueWh: 900 },
    });
    expect(changes.filter((c) => c.slice === "connectorSettings")).toHaveLength(
      2,
    );
    expect(changes).toContainEqual({ slice: "outbox", clear: true });
    expect(changes.some((c) => c.slice === "engine")).toBe(true);
  });

  it("names the secrets a snapshot was taken without and writes none of them", () => {
    const cp = station();
    cp.configuration.applyChange("AuthorizationKey", KEY);
    const { store, changes } = recording();
    const report = restoreSnapshot(
      store,
      JSON.parse(JSON.stringify(cp.snapshot())),
      cp.ocppVersion,
    );
    expect(report.missingSecrets).toEqual(["variables.AuthorizationKey"]);
    expect(JSON.stringify(changes)).not.toContain(KEY);
    expect(
      changes.some(
        (c) => c.slice === "configuration" && c.key === "AuthorizationKey",
      ),
    ).toBe(false);
  });

  it("takes the secrets of a snapshot that has them", () => {
    const cp = station();
    cp.configuration.applyChange("AuthorizationKey", KEY);
    const { store, changes } = recording();
    const report = restoreSnapshot(
      store,
      JSON.parse(JSON.stringify(cp.snapshot(true))),
      cp.ocppVersion,
    );
    expect(report.missingSecrets).toEqual([]);
    expect(changes).toContainEqual({
      slice: "configuration",
      key: "AuthorizationKey",
      value: JSON.stringify(KEY),
    });
  });

  it("changes nothing when it refuses: another version, a newer schema, a broken part", () => {
    const cp = station();
    const snapshot = JSON.parse(JSON.stringify(cp.snapshot()));
    const broken = {
      ...snapshot,
      connectors: { v: 1, data: { "1": { runtime: { status: 7 } } } },
    };
    for (const [value, version] of [
      [snapshot, "OCPP-2.0.1"],
      [{ ...snapshot, schema: 2 }, cp.ocppVersion],
      [broken, cp.ocppVersion],
    ] as const) {
      const { store, changes } = recording();
      expect(() => restoreSnapshot(store, value, version)).toThrow();
      expect(changes).toEqual([]);
    }
  });

  it("says what a restart does not keep either", () => {
    const cp = station();
    const { store } = recording();
    const report = restoreSnapshot(
      store,
      JSON.parse(JSON.stringify(cp.snapshot())),
      cp.ocppVersion,
    );
    expect(report.notRestored).toContain("connectors.error");
  });

  describe("another station's live traffic", () => {
    /** A snapshot of a station with an open transaction and a waiting message. */
    function busy() {
      const cp = station();
      const snapshot = JSON.parse(JSON.stringify(cp.snapshot())) as {
        connectors: {
          data: Record<string, { runtime: Record<string, unknown> }>;
        };
        outbox: { v: number; data: unknown[] };
      };
      const runtime = snapshot.connectors.data["1"].runtime;
      runtime.status = "Charging";
      runtime.cablePlugged = true;
      runtime.facts = undefined;
      runtime.transaction = {
        id: 7,
        startTime: "2030-01-01T00:00:00.000Z",
        stopTime: null,
        idTag: "TAG-1",
      };
      snapshot.outbox = {
        v: 1,
        data: [
          {
            messageId: "m1",
            action: "StopTransaction",
            connectorId: 1,
            payload: { transactionId: 7 },
            attempts: 0,
            createdAt: "2030-01-01T00:00:00.000Z",
            seq: 1,
          },
        ],
      };
      return { cp, snapshot };
    }

    it("leaves an open session and the waiting messages out by default, and says so", () => {
      const { cp, snapshot } = busy();
      const { store, changes } = recording();
      const report = restoreSnapshot(store, snapshot, cp.ocppVersion);
      expect(report.droppedOpenSessions).toEqual([1]);
      expect(report.droppedMessages).toBe(1);
      const row = changes.find(
        (c) => c.slice === "connector" && c.connectorId === 1,
      );
      expect(row).toMatchObject({
        runtime: { status: "Preparing", transaction: null },
      });
      expect(changes.some((c) => c.slice === "outbox" && "insert" in c)).toBe(
        false,
      );
    });

    it("keeps them when asked to", () => {
      const { cp, snapshot } = busy();
      const { store, changes } = recording();
      const report = restoreSnapshot(store, snapshot, cp.ocppVersion, {
        keepOpenSession: true,
        keepWaitingMessages: true,
      });
      expect(report.droppedOpenSessions).toEqual([]);
      expect(report.droppedMessages).toBe(0);
      expect(
        changes.find((c) => c.slice === "connector" && c.connectorId === 1),
      ).toMatchObject({
        runtime: { status: "Charging", transaction: { id: 7 } },
      });
      expect(
        changes.filter((c) => c.slice === "outbox" && "insert" in c),
      ).toHaveLength(1);
    });
  });

  it("a station Inoperative as a whole comes back with its own availability (connector 0 row), 1.6 and 2.x", async () => {
    for (const ocppVersion of ["OCPP-1.6J", "OCPP-2.0.1"] as const) {
      const cp = makeChargePoint({ ocppVersion, connectorCount: 2 });
      stations.push(cp);
      const handle =
        availabilityBehavior(cp).onCall!.ChangeAvailability!.handle;
      const request =
        ocppVersion === "OCPP-1.6J"
          ? { connectorId: 0, type: "Inoperative" }
          : { operationalStatus: "Inoperative" };
      const result = (await handle(request as never, {} as never)) as {
        after?: () => Promise<void>;
      };
      await result.after?.();
      const { store, changes } = recording();
      restoreSnapshot(
        store,
        JSON.parse(JSON.stringify(cp.snapshot())),
        cp.ocppVersion,
      );
      expect(changes).toContainEqual(
        expect.objectContaining({
          slice: "connectorSettings",
          connectorId: 0,
          availability: "Inoperative",
        }),
      );
    }
  });
});
