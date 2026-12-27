// A behavior that delays the BootNotification: it drops the station's own boot
// (beforeSend) and sends one itself later through ctx.send. The answer must
// count like the station's own (registration state, boot gate), or the station
// stays closed and its later messages wait for the next reset.
import { afterEach, describe, expect, test } from "bun:test";
import type { Behavior } from "@ocpp-cp-simulator/contracts/behavior";
import { OCPPStatus } from "../../cp/domain/types/OcppTypes";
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
