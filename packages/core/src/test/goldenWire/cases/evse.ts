import type { ChargePointTransportOptions } from "../../../cp/domain/charge-point/ChargePoint";
import type { GoldenCase } from "./helpers";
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

/** Stations whose EVSEs have more than one connector. */
export const evseCases: GoldenCase[] = [
  c16("evse-boot", settle, station),
  c201("evse-boot", settle, station),
];
