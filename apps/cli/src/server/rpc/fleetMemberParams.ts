import {
  expandIdPattern,
  type FleetGroup,
  type FleetMember,
} from "@ocpp-cp-simulator/contracts/index";
import { stripUndefined } from "./provisioningHelpers";

/**
 * What a fleet-template line adds to the blueprint's parameters, later wins:
 * the group's `csms`, the line's `overrides`, then the line's `ocppIdentity`
 * (expanded like the id for a range).
 */
export function fleetMemberParams(
  group: FleetGroup,
  member: FleetMember,
  index: number,
): Record<string, unknown> {
  const identity = member.ocppIdentity;
  return {
    ...stripUndefined(group.csms ?? {}),
    ...stripUndefined(member.overrides ?? {}),
    ...(identity === undefined
      ? {}
      : {
          ocppIdentity:
            member.idPattern === undefined
              ? identity
              : expandIdPattern(identity, index),
        }),
  };
}
