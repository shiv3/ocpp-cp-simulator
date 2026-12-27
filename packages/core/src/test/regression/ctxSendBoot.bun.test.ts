// A behavior that delays the BootNotification: it drops the station's own boot
// (beforeSend) and sends one itself later through ctx.send. The answer must
// count like the station's own (registration state, boot gate), or the station
// stays closed and its later messages wait for the next reset.
import { afterEach, describe, expect, test } from "bun:test";
import type { Behavior } from "@ocpp-cp-simulator/contracts/behavior";
import { OCPPStatus } from "../../cp/domain/types/OcppTypes";
import { drainMicrotasks, VirtualClock } from "../../cp/shared/clock";
import { Rig } from "../goldenWire/rig";
import type { CsmsResponder } from "../goldenWire/FakeCsms";
import { runBehavior, type BehaviorRun } from "../behavior/runBehavior";

let run: BehaviorRun | undefined;
afterEach(async () => {
  await run?.dispose();
  run = undefined;
});

const BOOT_16 = { chargePointVendor: "Acme", chargePointModel: "T-1" };
const BOOT_2X = {
  reason: "PowerUp",
  chargingStation: { vendorName: "Acme", model: "T-1" },
};

/** Drops the station's own boot and sends one itself when the socket opens. */
function lateBoot(
  payload: Record<string, unknown>,
  applyResponse?: boolean,
): Behavior {
  let dropped = false;
  return {
    api: 1,
    id: "late-boot",
    beforeSend: {
      BootNotification: () => {
        if (dropped) return {};
        dropped = true;
        return { drop: true };
      },
    },
    on: {
      connected: (_event, ctx) => {
        void ctx
          .send("BootNotification", payload, {
            ...(applyResponse === undefined ? {} : { applyResponse }),
          })
          .catch(() => undefined);
      },
    },
  };
}

for (const [version, payload] of [
  ["1.6", BOOT_16],
  ["2.0.1", BOOT_2X],
] as const) {
  describe(`a boot sent with ctx.send (${version})`, () => {
    test("opens the boot gate like the station's own boot", async () => {
      run = await runBehavior({
        version,
        beforeConnect: (cp) => cp.loadBehavior(lateBoot(payload)),
      });
      expect(run.cp.bootAccepted).toBe(true);
      // The next messages go out at once, not after a reset.
      run.cp.updateConnectorStatus(1, OCPPStatus.Preparing);
      await run.settle();
      expect(
        run
          .callsOf("StatusNotification")
          .some(
            (f) =>
              (f.payload as { connectorStatus?: string; status?: string })
                .status === "Preparing" ||
              (f.payload as { connectorStatus?: string }).connectorStatus ===
                "Occupied",
          ),
      ).toBe(true);
    });
  });
}

describe("applyResponse: false on that boot", () => {
  test("keeps the answer from the station: the gate stays closed", async () => {
    run = await runBehavior({
      version: "1.6",
      beforeConnect: (cp) => cp.loadBehavior(lateBoot(BOOT_16, false)),
    });
    expect(run.cp.bootAccepted).toBe(false);
  });
});

/**
 * The reported case: the behavior drops the station's own boot and sends one
 * itself after a delay on the test clock; a transaction starts meanwhile.
 */
const DELAY_MS = 180_000;
const DELAY_PENDING_S = 30;

async function delayed(
  version: "1.6" | "2.0.1",
  boot: CsmsResponder | undefined,
) {
  const clock = new VirtualClock();
  const payload = version === "1.6" ? BOOT_16 : BOOT_2X;
  let dropped = false;
  const behavior: Behavior = {
    api: 1,
    id: "delayed-boot",
    beforeSend: {
      BootNotification: () => {
        if (dropped) return {};
        dropped = true;
        return { drop: true };
      },
    },
    main: async (ctx) => {
      await ctx.sleep(DELAY_MS);
      await ctx.send("BootNotification", payload);
    },
  };
  const rig = await Rig.create({
    version,
    memory: true,
    noConnect: true,
    simulation: { clock, seed: "delayed-boot" },
    ...(boot ? { responders: { BootNotification: boot } } : {}),
    beforeConnect: (cp) => cp.loadBehavior(behavior),
  });
  const advance = async (ms: number): Promise<void> => {
    await clock.advanceBy(ms);
    await rig.csms.settle();
    await drainMicrotasks();
  };
  rig.cp.connect();
  await rig.csms.settle();
  await drainMicrotasks();
  if (version === "2.0.1") rig.cp.evPlugIn(1);
  rig.cp.startTransaction("TAG-1", 1);
  await advance(1000);
  const sent = (): string[] =>
    rig.csms.frames
      .filter((f) => f.dir === "CP>" && f.kind === "call")
      .map((f) => String(f.action));
  return { rig, advance, sent };
}

describe("a boot sent later with ctx.send, a transaction started meanwhile", () => {
  test("1.6: the queued StartTransaction and MeterValues go out at once after the answer, in order, without a reset", async () => {
    const { rig, advance, sent } = await delayed("1.6", undefined);
    try {
      expect(rig.cp.bootAccepted).toBe(false);
      expect(sent()).toEqual([]);
      await advance(DELAY_MS);
      expect(rig.cp.bootAccepted).toBe(true);
      const after = sent();
      expect(after[0]).toBe("BootNotification");
      const start = after.indexOf("StartTransaction");
      expect(start).toBeGreaterThan(0);
      const firstMeter = after.indexOf("MeterValues");
      expect(firstMeter === -1 || firstMeter > start).toBe(true);
      // Still going on, not waiting for a reset.
      const count = after.length;
      await advance(120_000);
      expect(sent().length).toBeGreaterThan(count);
    } finally {
      await rig.dispose();
    }
  });

  test("2.0.1: the transaction's events go on after the answer, without a reset", async () => {
    const { rig, advance, sent } = await delayed("2.0.1", undefined);
    try {
      await advance(DELAY_MS);
      expect(rig.cp.bootAccepted).toBe(true);
      const after = sent();
      expect(after).toContain("BootNotification");
      expect(
        after.filter((a) => a === "TransactionEvent").length,
      ).toBeGreaterThan(0);
      const count = after.length;
      await advance(120_000);
      expect(sent().length).toBeGreaterThan(count);
    } finally {
      await rig.dispose();
    }
  });

  test("1.6: answered Rejected first, the station stays closed and retries after the interval, as for its own boot, then the queue goes out", async () => {
    const rejected: CsmsResponder = (_payload, ctx) =>
      ctx.nth === 1
        ? {
            status: "Rejected",
            currentTime: "2030-01-01T00:00:00.000Z",
            interval: DELAY_PENDING_S,
          }
        : {
            status: "Accepted",
            currentTime: "2030-01-01T00:00:00.000Z",
            interval: 3600,
          };
    const { rig, advance, sent } = await delayed("1.6", rejected);
    try {
      await advance(DELAY_MS + 1000);
      // Rejected: closed, nothing of the transaction went out yet.
      expect(rig.cp.bootAccepted).toBe(false);
      expect(sent()).toEqual(["BootNotification"]);
      // The station boots again by itself after the interval.
      // (In steps: the boot is sent, then answered, then the queue goes out.)
      for (let t = 0; t < DELAY_PENDING_S * 1000 && !rig.cp.bootAccepted;) {
        await advance(1000);
        t += 1000;
      }
      expect(rig.cp.bootAccepted).toBe(true);
      await advance(1000);
      const after = sent();
      expect(after.filter((a) => a === "BootNotification")).toHaveLength(2);
      expect(after).toContain("StartTransaction");
    } finally {
      await rig.dispose();
    }
  });
});
