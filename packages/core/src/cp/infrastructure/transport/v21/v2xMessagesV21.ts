import type {
  AFRRSignalResponseV21,
  NotifyAllowedEnergyTransferRequestV21,
  NotifyAllowedEnergyTransferResponseV21,
} from "@ocpp-cp-simulator/ocpp/v21/index";
import type {
  V201HandlerResult,
  V201InboundContext,
} from "../v201/inboundRegistryV201";
import {
  bidirectionalOf,
  isBidirectionalStation,
  v2xStateOf,
} from "./v2xStationState";

/**
 * NotifyAllowedEnergyTransfer (Q02): the CSMS changes the energy transfer
 * modes it allows for a running transaction. A station without a
 * bidirectional connector answers Rejected, as before (#1159).
 *
 * Q02.FR.06: Accepted, and the list is kept for the transaction. The ISO
 * 15118 service renegotiation and the NotifyEVChargingNeedsRequest that
 * follow it (Q02.FR.07) are not simulated.
 */
export function handleNotifyAllowedEnergyTransferV21(
  payload: unknown,
  ctx: V201InboundContext,
): V201HandlerResult {
  const rejected = (reasonCode?: string): V201HandlerResult => ({
    response: {
      status: "Rejected",
      ...(reasonCode !== undefined && { statusInfo: { reasonCode } }),
    } satisfies NotifyAllowedEnergyTransferResponseV21,
  });
  if (!isBidirectionalStation(ctx.chargePoint)) return rejected();
  const { transactionId, allowedEnergyTransfer } =
    payload as NotifyAllowedEnergyTransferRequestV21;
  const connector = [...ctx.chargePoint.connectors.values()].find(
    (c) =>
      c.hasRunningTransaction &&
      String(c.transaction?.cpTransactionId ?? c.transaction?.id) ===
        transactionId,
  );
  if (!connector) return rejected("TxNotFound");
  // The transaction runs on an EVSE that only charges: there is no service
  // to change to.
  if (!bidirectionalOf(connector)) return rejected("UnsupportedRequest");
  v2xStateOf(ctx.chargePoint).allowedEnergyTransfer.set(transactionId, [
    ...allowedEnergyTransfer,
  ]);
  return {
    response: {
      status: "Accepted",
    } satisfies NotifyAllowedEnergyTransferResponseV21,
  };
}

/**
 * AFRRSignal (Q08): Accepted only while a schedule period with a
 * `v2xSignalWattCurve` is active. The station does not run LocalFrequency,
 * so no period can have one: Rejected, on a bidirectional station with the
 * reason Q08.FR.11 names.
 */
export function handleAfrrSignalV21(
  _payload: unknown,
  ctx: V201InboundContext,
): V201HandlerResult {
  return {
    response: (isBidirectionalStation(ctx.chargePoint)
      ? { status: "Rejected", statusInfo: { reasonCode: "NoSignalWattCurve" } }
      : { status: "Rejected" }) satisfies AFRRSignalResponseV21,
  };
}
