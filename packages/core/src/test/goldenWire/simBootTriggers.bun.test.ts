import { afterEach, describe, expect, it } from "bun:test";

import type { ModemConfig } from "../../cp/domain/modem/CellularModem";
import type { CsmsResponder, WireVersion } from "./FakeCsms";
import { Rig } from "./rig";

/**
 * #929: a SIM swap changes the *next applicable* BootNotification, whatever
 * sends it: a CSMS Reset or a TriggerMessage(BootNotification). The swap
 * itself sends nothing, and each of those sends exactly one boot. 2.1 uses
 * the same `chargingStation.modem` projection as 2.0.1. Real station, real
 * socket, fake CSMS.
 */
const OLD = { iccid: "8944501234567890123", imsi: "310150123456789" };
const NEW = { iccid: "8900000000000000002", imsi: "310150000000002" };
const modem: ModemConfig = { sim: OLD };

const rigs: Rig[] = [];
afterEach(async () => {
  for (const rig of rigs.splice(0)) await rig.dispose();
});

const boots = (rig: Rig) =>
  rig.csms.frames.filter(
    (f) =>
      f.dir === "CP>" && f.kind === "call" && f.action === "BootNotification",
  );

/** The identifiers a BootNotification carried, in the version's place. */
function identifiers(
  version: WireVersion,
  payload: unknown,
): { iccid?: unknown; imsi?: unknown } {
  const p = payload as Record<string, unknown>;
  if (version === "1.6") return { iccid: p.iccid, imsi: p.imsi };
  const station = p.chargingStation as Record<string, unknown>;
  const m = (station.modem ?? {}) as Record<string, unknown>;
  return { iccid: m.iccid, imsi: m.imsi };
}

/** 2.x answers the first boot Pending: F06.FR.17 only lets a trigger ask
 *  for a BootNotification that has not been Accepted yet. */
const pendingFirst: CsmsResponder = (_payload, { nth }) => ({
  currentTime: "2030-01-01T00:00:00.000Z",
  interval: 300,
  status: nth === 1 ? "Pending" : "Accepted",
});

for (const version of ["1.6", "2.0.1", "2.1"] as const) {
  describe(`SIM-derived boot identifiers, OCPP ${version}`, () => {
    it("a cold boot reports the installed card", async () => {
      const rig = await Rig.create({ version, transportOptions: { modem } });
      rigs.push(rig);
      expect(boots(rig)).toHaveLength(1);
      expect(identifiers(version, boots(rig)[0]!.payload)).toEqual(OLD);
    });

    it("after a swap, the boot a CSMS Reset causes reports the new card", async () => {
      const rig = await Rig.create({ version, transportOptions: { modem } });
      rigs.push(rig);
      rig.cp.modem!.replaceSim(NEW);
      await rig.csms.settle();
      expect(boots(rig)).toHaveLength(1);
      const answer = await rig.csms.call("Reset", {
        type: version === "1.6" ? "Soft" : "Immediate",
      });
      expect((answer.payload as { status: string }).status).toBe("Accepted");
      await rig.csms.waitForCall("BootNotification", {
        nth: 2,
        timeoutMs: 30_000,
      });
      await rig.csms.settle();
      expect(boots(rig)).toHaveLength(2);
      expect(identifiers(version, boots(rig)[1]!.payload)).toEqual(NEW);
    });

    it("after a swap, a triggered BootNotification reports the new card", async () => {
      const rig = await Rig.create({
        version,
        transportOptions: { modem },
        ...(version === "1.6"
          ? {}
          : { responders: { BootNotification: pendingFirst } }),
      });
      rigs.push(rig);
      rig.cp.modem!.replaceSim(NEW);
      await rig.csms.settle();
      expect(boots(rig)).toHaveLength(1);
      const answer = await rig.csms.call("TriggerMessage", {
        requestedMessage: "BootNotification",
      });
      expect((answer.payload as { status: string }).status).toBe("Accepted");
      await rig.csms.waitForCall("BootNotification", {
        nth: 2,
        timeoutMs: 30_000,
      });
      await rig.csms.settle();
      expect(boots(rig)).toHaveLength(2);
      expect(identifiers(version, boots(rig)[1]!.payload)).toEqual(NEW);
    });
  });
}

for (const version of ["2.0.1", "2.1"] as const) {
  describe(`cellular restore and #702, OCPP ${version}`, () => {
    const cellular: ModemConfig = { networkInterface: "cellular", sim: OLD };

    it("a restored link resumes without a boot; with BootOnReconnect it boots once", async () => {
      for (const bootOnReconnect of [false, true]) {
        const rig = await Rig.create({
          version,
          transportOptions: {
            modem: cellular,
            reconnect: { mode: "fixed", baseDelayMs: 50, maxAttempts: 3 },
          },
        });
        rigs.push(rig);
        if (bootOnReconnect) {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the simulator key, set off the wire
          (rig.cp as any).configuration.applyChange("BootOnReconnect", "true");
        }
        const opens = rig.csms.openCount;
        rig.cp.modem!.suspendSubscription();
        await new Promise((r) => setTimeout(r, 300));
        expect(rig.csms.connected).toBe(false);
        rig.cp.modem!.activateSubscription();
        await rig.reconnected(opens + 1);
        await rig.csms.settle();
        expect(rig.csms.openCount).toBe(opens + 1);
        expect(boots(rig)).toHaveLength(bootOnReconnect ? 2 : 1);
        if (bootOnReconnect) {
          expect(identifiers(version, boots(rig)[1]!.payload)).toEqual(OLD);
        }
      }
    });
  });
}
