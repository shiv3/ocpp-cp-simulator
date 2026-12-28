import type {
  AdjustPeriodicEventStreamResponse as AdjustPeriodicEventStreamResponseV21,
  ClearDERControlRequest as ClearDERControlRequestV21,
  ClearDERControlResponse as ClearDERControlResponseV21,
  ClearTariffsResponse as ClearTariffsResponseV21,
  GetDERControlRequest as GetDERControlRequestV21,
  GetDERControlResponse as GetDERControlResponseV21,
  GetPeriodicEventStreamResponse as GetPeriodicEventStreamResponseV21,
  GetTariffsResponse as GetTariffsResponseV21,
  NotifyWebPaymentStartedResponse as NotifyWebPaymentStartedResponseV21,
  RequestBatterySwapResponse as RequestBatterySwapResponseV21,
  UsePriorityChargingRequest as UsePriorityChargingRequestV21,
  UsePriorityChargingResponse as UsePriorityChargingResponseV21,
} from "@open-ocpp-stack/ocpp-ts/model/v21";
import {
  buildV201InboundRegistry,
  type V201HandlerResult,
  type V201InboundHandler,
  type V201InboundRegistry,
} from "../v201/inboundRegistryV201";
import {
  buildCertificateHandlersV2x,
  V21_CERTIFICATE_MAPPING,
} from "../v201/certificatesV201";
import { createGetMonitoringReportHandlerV201 } from "../v201/variableMonitoringV201";
import { handleSetChargingProfileV21 } from "./setChargingProfileV21";
import { buildDerControlHandlersV21 } from "./derControlV21";
import {
  handleUpdateDynamicScheduleV21,
  handleSetChargingProfileV21 as handleSetChargingProfileV2xV21,
} from "./v2xChargingProfileV21";
import {
  handleAfrrSignalV21,
  handleNotifyAllowedEnergyTransferV21,
} from "./v2xMessagesV21";
import { derControlsOf, isBidirectionalStation } from "./v2xStationState";
import { payloadGuard, requestGuards } from "../../../shared/ocppPayloads";

const actionValidatorV21 = requestGuards("2.1");
const isValidAFRRSignalRequestV21 = payloadGuard(
  "2.1",
  "AFRRSignal",
  "request",
);
const isValidAdjustPeriodicEventStreamRequestV21 = payloadGuard(
  "2.1",
  "AdjustPeriodicEventStream",
  "request",
);
const isValidChangeTransactionTariffRequestV21 = payloadGuard(
  "2.1",
  "ChangeTransactionTariff",
  "request",
);
const isValidClearDERControlRequestV21 = payloadGuard(
  "2.1",
  "ClearDERControl",
  "request",
);
const isValidClearTariffsRequestV21 = payloadGuard(
  "2.1",
  "ClearTariffs",
  "request",
);
const isValidGetDERControlRequestV21 = payloadGuard(
  "2.1",
  "GetDERControl",
  "request",
);
const isValidGetPeriodicEventStreamRequestV21 = payloadGuard(
  "2.1",
  "GetPeriodicEventStream",
  "request",
);
const isValidGetTariffsRequestV21 = payloadGuard(
  "2.1",
  "GetTariffs",
  "request",
);
const isValidNotifyAllowedEnergyTransferRequestV21 = payloadGuard(
  "2.1",
  "NotifyAllowedEnergyTransfer",
  "request",
);
const isValidNotifyWebPaymentStartedRequestV21 = payloadGuard(
  "2.1",
  "NotifyWebPaymentStarted",
  "request",
);
const isValidRequestBatterySwapRequestV21 = payloadGuard(
  "2.1",
  "RequestBatterySwap",
  "request",
);
const isValidSetDERControlRequestV21 = payloadGuard(
  "2.1",
  "SetDERControl",
  "request",
);
const isValidSetDefaultTariffRequestV21 = payloadGuard(
  "2.1",
  "SetDefaultTariff",
  "request",
);
const isValidUpdateDynamicScheduleRequestV21 = payloadGuard(
  "2.1",
  "UpdateDynamicSchedule",
  "request",
);
const isValidUsePriorityChargingRequestV21 = payloadGuard(
  "2.1",
  "UsePriorityCharging",
  "request",
);

// Shared actions whose 2.1 payload differs from 2.0.1's.
const V21_SHARED_HANDLERS: Readonly<
  Record<string, V201InboundHandler["handle"]>
> = {
  // 2.1 N02.FR.22: NotifyMonitoringReport carries eventNotificationType.
  GetMonitoringReport: createGetMonitoringReportHandlerV201("v21"),
  // 2.1 K01.FR.115, K01.FR.120, K01.FR.122-126: profile options the station
  // does not support are Rejected with a reasonCode.
  // On a bidirectional station the 2.1 V2X periods and the Dynamic kind
  // (#1159); the same answers as before otherwise.
  SetChargingProfile: (payload, ctx) =>
    isBidirectionalStation(ctx.chargePoint)
      ? handleSetChargingProfileV2xV21(payload, ctx)
      : handleSetChargingProfileV21(payload, ctx),
};

// The station supports no DER control type and stores no DER control.

/** R04.FR.36: a controlType is unsupported; R04.FR.30: without one, nothing
 *  matches (a missing field matches any value), so NotFound. */
function getDERControlStatus(
  request: GetDERControlRequestV21,
): GetDERControlResponseV21["status"] {
  return request.controlType !== undefined ? "NotSupported" : "NotFound";
}

/** R04.FR.41 / R04.FR.42: a controlId that was never set is NotFound;
 *  R04.FR.43: a controlType without controlId is unsupported; R04.FR.44: no
 *  controlType and no controlId clears every control of that isDefault, which
 *  is none, and is Accepted. */
function clearDERControlStatus(
  request: ClearDERControlRequestV21,
): ClearDERControlResponseV21["status"] {
  if (request.controlId !== undefined) return "NotFound";
  if (request.controlType !== undefined) return "NotSupported";
  return "Accepted";
}

// SetDERControl, GetDERControl and ClearDERControl (block R, #1159): a real
// control store on a station whose connectors name DER control types, the
// answers above otherwise.
const DER_HANDLERS = buildDerControlHandlersV21((ctx) =>
  derControlsOf(ctx.chargePoint),
);

function noLocalCostCalculation(): V201HandlerResult {
  return {
    response: {},
    callError: {
      code: "NotSupported",
      description: "Local cost calculation is not supported",
    },
  };
}

export function buildV21InboundRegistry(): V201InboundRegistry {
  const registry = new Map<string, V201InboundHandler>();

  for (const [action, entry] of buildV201InboundRegistry()) {
    registry.set(action, {
      validate: actionValidatorV21[action] ?? entry.validate,
      handle: V21_SHARED_HANDLERS[action] ?? entry.handle,
    });
  }

  // #456: the certificate handlers map 2.1's own enums (OEMRootCertificate,
  // V2G20Certificate). Re-setting an existing key keeps its position.
  for (const [action, handle] of Object.entries(
    buildCertificateHandlersV2x(V21_CERTIFICATE_MAPPING),
  )) {
    const entry = registry.get(action);
    if (entry) registry.set(action, { validate: entry.validate, handle });
  }

  registry.set("AFRRSignal", {
    validate: isValidAFRRSignalRequestV21,
    handle: handleAfrrSignalV21,
  });

  registry.set("AdjustPeriodicEventStream", {
    validate: isValidAdjustPeriodicEventStreamRequestV21,
    handle: () => ({
      response: {
        status: "Rejected",
      } satisfies AdjustPeriodicEventStreamResponseV21,
    }),
  });

  registry.set("ChangeTransactionTariff", {
    validate: isValidChangeTransactionTariffRequestV21,
    // I11.FR.01: no local cost calculation, so a CALLERROR, not a status.
    handle: () => noLocalCostCalculation(),
  });

  registry.set("ClearDERControl", {
    validate: isValidClearDERControlRequestV21,
    handle: (payload, ctx) =>
      derControlsOf(ctx.chargePoint)
        ? DER_HANDLERS.ClearDERControl(payload, ctx)
        : {
            response: {
              status: clearDERControlStatus(
                payload as ClearDERControlRequestV21,
              ),
            } satisfies ClearDERControlResponseV21,
          },
  });

  registry.set("ClearTariffs", {
    validate: isValidClearTariffsRequestV21,
    handle: () => ({
      response: {
        clearTariffsResult: [
          { status: "NoTariff" },
        ] as ClearTariffsResponseV21["clearTariffsResult"],
      } satisfies ClearTariffsResponseV21,
    }),
  });

  registry.set("GetDERControl", {
    validate: isValidGetDERControlRequestV21,
    handle: (payload, ctx) =>
      derControlsOf(ctx.chargePoint)
        ? DER_HANDLERS.GetDERControl(payload, ctx)
        : {
            response: {
              status: getDERControlStatus(payload as GetDERControlRequestV21),
            } satisfies GetDERControlResponseV21,
          },
  });

  registry.set("GetPeriodicEventStream", {
    validate: isValidGetPeriodicEventStreamRequestV21,
    handle: () => ({
      response: {} satisfies GetPeriodicEventStreamResponseV21,
    }),
  });

  registry.set("GetTariffs", {
    validate: isValidGetTariffsRequestV21,
    handle: () => ({
      response: { status: "NoTariff" } satisfies GetTariffsResponseV21,
    }),
  });

  registry.set("NotifyAllowedEnergyTransfer", {
    validate: isValidNotifyAllowedEnergyTransferRequestV21,
    handle: handleNotifyAllowedEnergyTransferV21,
  });

  registry.set("NotifyWebPaymentStarted", {
    validate: isValidNotifyWebPaymentStartedRequestV21,
    handle: () => ({
      response: {} satisfies NotifyWebPaymentStartedResponseV21,
    }),
  });

  registry.set("RequestBatterySwap", {
    validate: isValidRequestBatterySwapRequestV21,
    handle: () => ({
      response: { status: "Rejected" } satisfies RequestBatterySwapResponseV21,
    }),
  });

  registry.set("SetDERControl", {
    validate: isValidSetDERControlRequestV21,
    handle: DER_HANDLERS.SetDERControl,
  });

  registry.set("SetDefaultTariff", {
    validate: isValidSetDefaultTariffRequestV21,
    // I07.FR.01: TariffCostCtrlr is absent, so a CALLERROR, not a status.
    handle: () => noLocalCostCalculation(),
  });

  registry.set("UpdateDynamicSchedule", {
    validate: isValidUpdateDynamicScheduleRequestV21,
    handle: handleUpdateDynamicScheduleV21,
  });

  registry.set("UsePriorityCharging", {
    validate: isValidUsePriorityChargingRequestV21,
    handle: (payload, ctx) => {
      const { transactionId, activate } =
        payload as UsePriorityChargingRequestV21;
      const ongoing = Array.from(ctx.chargePoint.connectors.values()).some(
        (connector) =>
          connector.hasRunningTransaction &&
          connector.transaction?.cpTransactionId === transactionId,
      );
      if (!ongoing) {
        // K21.FR.02
        return {
          response: {
            status: "Rejected",
            statusInfo: { reasonCode: "TxNotFound" },
          } satisfies UsePriorityChargingResponseV21,
        };
      }
      // K21.FR.06: nothing to deactivate. K21.FR.01: the station never
      // installs a PriorityCharging profile, so activation finds none.
      return {
        response: (activate
          ? { status: "NoProfile", statusInfo: { reasonCode: "NotFound" } }
          : { status: "Accepted" }) satisfies UsePriorityChargingResponseV21,
      };
    },
  });

  return registry;
}
