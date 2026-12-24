import type { ChargePointTransportOptions } from "../../../cp/domain/charge-point/ChargePoint";
import type { GoldenCase } from "./helpers";
import type { Rig } from "../rig";
import { c16, c201, settle } from "./helpers";

/** EVSE 1 has connectors 1 and 2, EVSE 2 has connector 3 (#628). */
const TWO_AND_ONE: ChargePointTransportOptions = {
  topology: {
    evses: [
      { connectors: [{ connectorType: "cCCS2" }, { connectorType: "cG105" }] },
      { connectors: [{ connectorType: "sType2" }] },
    ],
  },
};
const station = { connectors: 3, transportOptions: TWO_AND_ONE };

/** One session on each connector of EVSE 1, and what the CSMS sees at the other
 *  one meanwhile. `ask`: a remote start for the EVSE that is in use. */
const oneAtATime =
  (ask: (rig: Rig) => Promise<unknown>) =>
  async (rig: Rig): Promise<void> => {
    for (const [mine, other] of [
      [1, 2],
      [2, 1],
    ] as const) {
      rig.plugIn(mine);
      await settle(rig);
      await rig.startLocal(`TAG-${mine}`, mine);
      await rig.cp.startTransaction("TAG-OTHER", other);
      await ask(rig);
      await rig.stopAndSettle(mine);
      rig.unplug(mine);
      await settle(rig);
    }
  };

/** Stations whose EVSEs have more than one connector. */
export const evseCases: GoldenCase[] = [
  c16("evse-boot", settle, station),
  c201("evse-boot", settle, station),
  c16(
    "evse-one-at-a-time",
    oneAtATime(async (rig) => {
      await rig.csms.call("TriggerMessage", {
        requestedMessage: "StatusNotification",
      });
      await rig.csms.call("RemoteStartTransaction", {
        idTag: "TAG-R",
        connectorId: rig.cp.getConnector(1)!.hasRunningTransaction ? 2 : 1,
      });
      await settle(rig);
    }),
    station,
  ),
  c201(
    "evse-one-at-a-time",
    oneAtATime(async (rig) => {
      await rig.csms.call("RequestStartTransaction", {
        idToken: { idToken: "TAG-R", type: "ISO14443" },
        remoteStartId: 7,
        evseId: 1,
      });
      await settle(rig);
    }),
    station,
  ),
  // The requests that name an EVSE, with a session on its second connector.
  c201(
    "evse-requests",
    async (rig) => {
      await settle(rig);
      rig.plugIn(2);
      await rig.startLocal("TAG-2", 2);
      await rig.csms.call("GetReport", {
        requestId: 1,
        componentVariable: [
          { component: { name: "EVSE" } },
          { component: { name: "Connector" } },
        ],
      });
      await rig.csms.call("TriggerMessage", {
        requestedMessage: "MeterValues",
        evse: { id: 1 },
      });
      await settle(rig);
      await rig.csms.call("Reset", { type: "Immediate", evseId: 1 });
      await settle(rig);
    },
    station,
  ),
  // "If an EVSE is reserved, all of its connectors are reported as reserved"
  // (H01.FR.23), until a session on its second connector uses it up.
  c201(
    "evse-reservation",
    async (rig) => {
      await settle(rig);
      const reserve = (id: number, evseId: number) =>
        rig.csms.call("ReserveNow", {
          id,
          evseId,
          expiryDateTime: "2030-01-01T00:00:00Z",
          idToken: { idToken: "TAG-2", type: "ISO14443" },
        });
      await reserve(1, 1);
      await settle(rig);
      await rig.csms.call("CancelReservation", { reservationId: 1 });
      await settle(rig);
      await reserve(2, 1);
      await settle(rig);
      rig.plugIn(2);
      await rig.startLocal("TAG-2", 2);
      await settle(rig);
    },
    station,
  ),
  // One reservation for each EVSE with the type: only those report Reserved
  // (H01.FR.24), and a type the station does not have is Rejected.
  c201(
    "evse-reserve-connector-type",
    async (rig) => {
      rig.cp.configuration.setRuntimeValue(
        "ReserveConnectorZeroSupported",
        true,
      );
      await settle(rig);
      const reserve = (id: number, connectorType: string) =>
        rig.csms.call("ReserveNow", {
          id,
          connectorType,
          expiryDateTime: "2030-01-01T00:00:00Z",
          idToken: { idToken: "TAG-2", type: "ISO14443" },
        });
      await reserve(1, "cTesla");
      await reserve(2, "cCCS2");
      await settle(rig);
      await reserve(3, "cCCS2");
      rig.plugIn(1);
      await rig.startLocal("TAG-2", 1);
      await settle(rig);
    },
    station,
  ),
  // A profile of EVSE 1 holds on its second connector, and is reported once.
  c201(
    "evse-charging-profile",
    async (rig) => {
      await settle(rig);
      rig.plugIn(2);
      await rig.startLocal("TAG-2", 2);
      await settle(rig);
      await rig.csms.call("SetChargingProfile", {
        evseId: 1,
        chargingProfile: {
          id: 1,
          stackLevel: 0,
          chargingProfilePurpose: "TxDefaultProfile",
          chargingProfileKind: "Relative",
          chargingSchedule: [
            {
              id: 1,
              chargingRateUnit: "W",
              chargingSchedulePeriod: [{ startPeriod: 0, limit: 0 }],
            },
          ],
        },
      });
      await settle(rig);
      await rig.csms.call("GetChargingProfiles", {
        requestId: 1,
        chargingProfile: {},
      });
      await settle(rig);
      await rig.csms.call("ClearChargingProfile", { chargingProfileId: 1 });
      await settle(rig);
    },
    station,
  ),
];
