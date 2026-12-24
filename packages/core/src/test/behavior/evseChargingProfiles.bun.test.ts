// #628: the charging profiles of an EVSE with connectors 1 and 2 (EVSE 2 has
// connector 3). A 2.x profile is of the EVSE (`evseId`), so it limits whichever
// connector is in use; a 1.6 profile is of the connector.
import { afterEach, describe, expect, test } from "bun:test";
import { OCPPStatus } from "../../cp/domain/types/OcppTypes";
import { runBehavior, type BehaviorRun } from "./runBehavior";

const transportOptions = {
  topology: { evses: [{ connectors: [{}, {}] }, { connectors: [{}] }] },
};

let run: BehaviorRun;
afterEach(() => run.dispose());

const answer = async (action: string, payload: object) => {
  const { payload: response } = await run.call(action, payload);
  await run.settle();
  return response as Record<string, unknown>;
};
const active = () =>
  [1, 2, 3].map(
    (id) =>
      run.cp.getConnector(id)?.getActiveChargingProfile()?.chargingProfileId,
  );
const charge = async (connectorId: number) => {
  run.cp.evPlugIn(connectorId);
  await run.cp.startTransaction("TAG", connectorId);
  await run.settle();
  run.cp.updateConnectorStatus(connectorId, OCPPStatus.Charging);
  await run.settle();
};

for (const version of ["2.0.1", "2.1"] as const) {
  describe(`${version}: the charging profiles of an EVSE`, () => {
    const start = async () => {
      run = await runBehavior({ version, connectors: 3, transportOptions });
    };
    const set = async (
      id: number,
      evseId: number,
      over: {
        purpose?: string;
        periods?: { startPeriod: number; limit: number }[];
        duration?: number;
      } = {},
    ) =>
      (
        await answer("SetChargingProfile", {
          evseId,
          chargingProfile: {
            id,
            stackLevel: id,
            chargingProfilePurpose: over.purpose ?? "TxDefaultProfile",
            chargingProfileKind: "Relative",
            chargingSchedule: [
              {
                id,
                chargingRateUnit: "W",
                duration: over.duration,
                chargingSchedulePeriod: over.periods ?? [
                  { startPeriod: 0, limit: 5000 },
                ],
              },
            ],
          },
        })
      ).status;

    test("a TxDefaultProfile limits the connector in use, whichever it is", async () => {
      await start();
      expect(await set(1, 1)).toBe("Accepted");
      expect(active()).toEqual([1, 1, undefined]);
      await charge(2);
      expect(run.cp.getConnector(2)!.currentScheduleLimitWatts()).toBe(5000);
      // A limit of 0 pauses the session, and its end resumes it.
      expect(await set(2, 1, { periods: [{ startPeriod: 0, limit: 0 }] })).toBe(
        "Accepted",
      );
      expect(run.cp.getConnector(2)!.status).toBe(OCPPStatus.SuspendedEVSE);
      expect(run.cp.getConnector(1)!.status).toBe(OCPPStatus.Available);
      await answer("ClearChargingProfile", { chargingProfileId: 2 });
      expect(run.cp.getConnector(2)!.status).toBe(OCPPStatus.Charging);
    });

    test("a TxProfile is of the running transaction and goes with it", async () => {
      await start();
      await set(1, 1);
      await charge(2);
      const applied: number[] = [];
      run.cp.events.on("chargingProfileApplied", ({ connectorId }) =>
        applied.push(connectorId),
      );
      expect(
        await set(2, 1, {
          purpose: "TxProfile",
          periods: [{ startPeriod: 0, limit: 7000 }],
          duration: 60,
        }),
      ).toBe("Accepted");
      expect(applied).toEqual([2]);
      const limit = async () => {
        const { schedule } = await answer("GetCompositeSchedule", {
          evseId: 1,
          duration: 30,
        });
        return (schedule as { chargingSchedulePeriod: { limit: number }[] })
          .chargingSchedulePeriod[0].limit;
      };
      expect(await limit()).toBe(7000);
      // Its duration counts from the start of the session on connector 2.
      await run.advance(61_000);
      expect(await limit()).toBe(5000);
      await run.cp.stopTransaction(run.cp.getConnector(2)!);
      await run.settle();
      expect(active()).toEqual([1, 1, undefined]);
    });

    test("it is reported and cleared once, for the EVSE", async () => {
      await start();
      await set(1, 1);
      await set(2, 2);
      const report = async (evseId?: number) => {
        const before = run.callsOf("ReportChargingProfiles").length;
        await answer("GetChargingProfiles", {
          requestId: 1,
          chargingProfile: {},
          ...(evseId !== undefined && { evseId }),
        });
        return run
          .callsOf("ReportChargingProfiles")
          .slice(before)
          .map(({ payload }) => {
            const { evseId: of, chargingProfile } = payload as {
              evseId: number;
              chargingProfile: { id: number }[];
            };
            return [of, chargingProfile.map(({ id }) => id)];
          });
      };
      expect(await report()).toEqual([
        [1, [1]],
        [2, [2]],
      ]);
      await charge(2);
      expect(await report(1)).toEqual([[1, [1]]]);
      const cleared: number[] = [];
      run.cp.events.on("chargingProfilesCleared", ({ profiles }) =>
        cleared.push(...profiles.map((p) => p.chargingProfileId)),
      );
      await answer("ClearChargingProfile", {
        chargingProfileCriteria: { chargingProfilePurpose: "TxDefaultProfile" },
      });
      expect(cleared).toEqual([1, 2]);
      expect(active()).toEqual([undefined, undefined, undefined]);
    });

    test("each connector tells that its profiles changed", async () => {
      await start();
      const told: [number, number][] = [];
      for (const connector of run.cp.connectors.values()) {
        connector.events.on("chargingProfilesChange", ({ profiles }) =>
          told.push([connector.id, profiles.length]),
        );
      }
      await set(1, 1);
      await answer("ClearChargingProfile", { chargingProfileId: 1 });
      expect(told).toEqual([
        [1, 1],
        [2, 1],
        [1, 0],
        [2, 0],
      ]);
    });

    test("it stays until the last connector of the EVSE is removed", async () => {
      await start();
      await set(1, 1);
      const cleared: string[] = [];
      run.cp.events.on("chargingProfilesCleared", ({ reason }) =>
        cleared.push(reason),
      );
      run.cp.removeConnector(1);
      expect(cleared).toEqual([]);
      expect(active()).toEqual([undefined, 1, undefined]);
      expect(await set(2, 1)).toBe("Accepted");
      expect(active()).toEqual([undefined, 2, undefined]);
      run.cp.removeConnector(2);
      expect(cleared).toEqual(["ConnectorRemoved"]);
    });
  });
}

test("1.6: a profile is of its connector, not of the EVSE", async () => {
  run = await runBehavior({ version: "1.6", connectors: 3, transportOptions });
  await answer("SetChargingProfile", {
    connectorId: 1,
    csChargingProfiles: {
      chargingProfileId: 1,
      stackLevel: 1,
      chargingProfilePurpose: "TxDefaultProfile",
      chargingProfileKind: "Relative",
      chargingSchedule: {
        chargingRateUnit: "W",
        chargingSchedulePeriod: [{ startPeriod: 0, limit: 5000 }],
      },
    },
  });
  expect(active()).toEqual([1, undefined, undefined]);
});
