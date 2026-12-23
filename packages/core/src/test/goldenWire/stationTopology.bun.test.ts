import { afterEach, describe, expect, it } from "bun:test";

import type { ChargePointTransportOptions } from "../../cp/domain/charge-point/ChargePoint";
import { Rig } from "./rig";

const cleanups: (() => Promise<unknown> | unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** EVSE 1 holds connectors 1 and 2 (CCS2 + CHAdeMO), EVSE 2 holds connector 3. */
const TOPOLOGY: ChargePointTransportOptions = {
  topology: {
    evses: [
      { connectors: [{ connectorType: "cCCS2" }, { connectorType: "cG105" }] },
      { connectors: [{ connectorType: "sType2" }] },
    ],
  },
};

function statusRefs(rig: Rig): unknown[] {
  return rig.frames
    .filter((f) => f.dir === "CP>" && f.action === "StatusNotification")
    .map((f) => {
      const p = f.payload as Record<string, unknown>;
      return rig.is16
        ? { connectorId: p.connectorId }
        : { evseId: p.evseId, connectorId: p.connectorId };
    });
}

describe("configured station topology (#628, slice 1)", () => {
  it("2.0.1 reports every connector under its EVSE", async () => {
    const rig = await Rig.create({
      version: "2.0.1",
      connectors: 3,
      transportOptions: TOPOLOGY,
    });
    cleanups.push(() => rig.dispose());
    const refs = statusRefs(rig);
    expect(refs).toContainEqual({ evseId: 1, connectorId: 1 });
    expect(refs).toContainEqual({ evseId: 1, connectorId: 2 });
    expect(refs).toContainEqual({ evseId: 2, connectorId: 1 });
    expect(refs).not.toContainEqual({ evseId: 3, connectorId: 1 });
  });

  it("1.6 keeps the flat connector view", async () => {
    const rig = await Rig.create({
      version: "1.6",
      connectors: 3,
      transportOptions: TOPOLOGY,
    });
    cleanups.push(() => rig.dispose());
    const ids = (statusRefs(rig) as { connectorId: number }[])
      .map((r) => r.connectorId)
      .sort();
    const plain = await Rig.create({ version: "1.6", connectors: 3 });
    cleanups.push(() => plain.dispose());
    const plainIds = (statusRefs(plain) as { connectorId: number }[])
      .map((r) => r.connectorId)
      .sort();
    expect(ids).toEqual(plainIds);
    expect(new Set(ids)).toEqual(new Set([0, 1, 2, 3]));
  });

  it("2.0.1 without a topology still reports one connector per EVSE", async () => {
    const rig = await Rig.create({ version: "2.0.1", connectors: 3 });
    cleanups.push(() => rig.dispose());
    const refs = statusRefs(rig);
    for (const evseId of [1, 2, 3]) {
      expect(refs).toContainEqual({ evseId, connectorId: 1 });
    }
  });

  it("refuses a topology that does not cover the station", async () => {
    await expect(
      Rig.create({
        version: "2.0.1",
        connectors: 2,
        transportOptions: TOPOLOGY,
        noConnect: true,
      }),
    ).rejects.toThrow("topology has 3 connectors but the station has 2");
  });
});
