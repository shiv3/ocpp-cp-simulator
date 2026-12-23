import type {
  Behavior,
  BehaviorParams,
} from "@ocpp-cp-simulator/contracts/behavior";
import type { ChargePoint } from "../../../domain/charge-point/ChargePoint";
import { isOcpp2Version } from "../../../domain/types/OcppVersion";
import { LogType } from "../../../shared/Logger";

/**
 * The knob of UnlockConnector. `configured` is what the behavior always did:
 * answer the connector's `unlockResponse`, which the `unlockOutcome` scenario
 * node sets. Any other value answers that status for every connector,
 * whatever the connector holds.
 */
const PARAMS: BehaviorParams = {
  schema: {
    type: "object",
    properties: {
      outcome: {
        type: "string",
        enum: ["configured", "Unlocked", "UnlockFailed", "NotSupported"],
        title: "Outcome",
        description:
          "The status to answer when the CALL gets that far; configured keeps the connector's own (set by the unlockOutcome node). OCPP 2.x has no NotSupported: it answers UnlockFailed",
      },
    },
  },
  defaults: { outcome: "configured" },
};

/**
 * The default behavior of UnlockConnector.
 *
 * OCPP 1.6 (§5.17, §7.46): an unknown connector answers `NotSupported`
 * (errata 3.87); a transaction in flight is stopped first with reason
 * `UnlockCommand`; then the connector's configured `unlockResponse` is
 * returned (`Unlocked` by default, which a scenario can flip to
 * `UnlockFailed` or `NotSupported`).
 *
 * OCPP 2.x (F05): an unknown `(evseId, connectorId)` pair answers
 * `UnknownConnector` (F05.FR.03), an ongoing
 * authorized transaction `OngoingAuthorizedTransaction` (it is neither
 * unlocked nor stopped; F05.FR.02, so not one that still waits for its
 * idToken), otherwise `Unlocked` or `UnlockFailed` after the
 * connector's configured response.
 */
export function unlockBehavior(cp: ChargePoint): Behavior {
  return {
    api: 1,
    id: "default.unlock",
    params: PARAMS,
    onCall: {
      UnlockConnector: {
        mode: "replace",
        handle: (request, ctx) => {
          const outcome = ctx.params.outcome as string;
          if (isOcpp2Version(cp.ocppVersion)) {
            const { evseId, connectorId } = request as {
              evseId: number;
              connectorId: number;
            };
            // F05: the request names `(evseId, connectorId)`, both required.
            // The station topology (#628) resolves the pair; a connector
            // the EVSE does not have (e.g. connectorId 2 on a 1:1 station)
            // is unknown (F05.FR.03), never the EVSE's other connector.
            const id = cp.topology.connectorAt(evseId, connectorId);
            const connector =
              id === undefined ? undefined : cp.getConnector(id);
            if (!connector) return { response: { status: "UnknownConnector" } };
            // F05.FR.02: only an authorized transaction that still runs
            // keeps the connector locked. One the cable started that waits
            // for its idToken (TxStartPoint EVConnected, #697) is not
            // authorized yet: the unlock is attempted (F05.FR.04/05).
            const tx = connector.transaction;
            if (tx && tx.stopTime === null && !tx.awaitingAuthorization) {
              return {
                response: { status: "OngoingAuthorizedTransaction" },
              };
            }
            const wanted =
              outcome === "configured" ? connector.unlockResponse : outcome;
            return {
              response: {
                status: wanted === "Unlocked" ? "Unlocked" : "UnlockFailed",
              },
            };
          }

          const { connectorId } = request as { connectorId: number };
          const connector = cp.getConnector(connectorId);
          if (!connector) {
            cp.logger.warn(
              `UnlockConnector: unknown connectorId=${connectorId}`,
              LogType.OCPP,
            );
            return { response: { status: "NotSupported" } };
          }
          if (connector.transaction) {
            cp.logger.info(
              `UnlockConnector: stopping in-flight transaction on connector ${connectorId}`,
              LogType.OCPP,
            );
            cp.stopTransaction(connector, "UnlockCommand");
          }
          const status =
            outcome === "configured" ? connector.unlockResponse : outcome;
          cp.logger.info(
            `UnlockConnector connector=${connectorId} → ${status}`,
            LogType.OCPP,
          );
          return { response: { status } };
        },
      },
    },
  };
}
