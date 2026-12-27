import type { BehaviorContext } from "@ocpp-cp-simulator/contracts/behavior";
import type { ChargePoint } from "../../../domain/charge-point/ChargePoint";
import { OCPPStatus } from "../../../domain/types/OcppTypes";

/** Connectors this update made Unavailable, in `ctx.state`. */
const HELD = "heldConnectors";

export function heldIds(ctx: BehaviorContext): number[] {
  const held = ctx.state[HELD];
  return Array.isArray(held)
    ? held.filter((id): id is number => typeof id === "number")
    : [];
}

/** Holds idle connectors Unavailable during an update, and gives them back. */
export interface ConnectorHold {
  hold(ctx: BehaviorContext): void;
  release(ctx: BehaviorContext): void;
}

/**
 * OCPP 1.6 §5.19 / 2.x L01.FR.07: connectors that are not in use are set
 * Unavailable while the station waits for the sessions to end, and one that
 * becomes available meanwhile follows. Neither the availability nor the status
 * is persisted by the hold itself (a ChangeAvailability meanwhile saves
 * Operative for a held connector, #1069); `release` undoes it.
 *
 * An availability written on a held connector after the hold took it (a
 * ChangeAvailability, even to the same Inoperative) is not the hold's any
 * more: the connector leaves the held list and `release` leaves it alone
 * (#846). The watches live with the behavior instance, so a train that
 * replaces another keeps the connectors the first one held.
 */
export function connectorHold(cp: ChargePoint): ConnectorHold {
  const watches = new Map<number, () => void>();
  const unwatch = (id: number): void => {
    watches.get(id)?.();
    watches.delete(id);
  };
  return {
    hold(ctx) {
      const held = heldIds(ctx);
      for (const connector of cp.connectors.values()) {
        if (
          held.includes(connector.id) ||
          connector.transaction ||
          connector.availability !== "Operative" ||
          connector.status !== OCPPStatus.Available
        ) {
          continue;
        }
        cp.updateConnectorStatus(connector.id, OCPPStatus.Unavailable, {
          with: [{ kind: "availability", availability: "Inoperative" }],
        });
        held.push(connector.id);
        // #1069: the hold is no availability level, so it is never stored.
        const id = connector.id;
        unwatch(id);
        watches.set(
          id,
          connector.events.on("availabilityChange", () => {
            unwatch(id);
            ctx.state[HELD] = heldIds(ctx).filter((other) => other !== id);
          }),
        );
      }
      ctx.state[HELD] = held;
    },
    release(ctx) {
      const held = heldIds(ctx);
      // Before the writes below, or the release would hear itself.
      for (const id of [...watches.keys()]) unwatch(id);
      for (const id of held) {
        const connector = cp.getConnector(id);
        if (!connector) continue;
        if (connector.status === OCPPStatus.Unavailable) {
          cp.updateConnectorStatus(id, cp.statusWhenFree(id), {
            with: [{ kind: "availability", availability: "Operative" }],
          });
        } else {
          connector.availability = "Operative";
        }
      }
      ctx.state[HELD] = [];
    },
  };
}
