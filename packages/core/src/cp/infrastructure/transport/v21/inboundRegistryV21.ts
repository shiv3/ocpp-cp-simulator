import {
  actionValidatorV21,
  isValidAFRRSignalRequestV21,
  isValidAdjustPeriodicEventStreamRequestV21,
  isValidChangeTransactionTariffRequestV21,
  isValidClearDERControlRequestV21,
  isValidClearTariffsRequestV21,
  isValidGetDERControlRequestV21,
  isValidGetPeriodicEventStreamRequestV21,
  isValidGetTariffsRequestV21,
  isValidNotifyAllowedEnergyTransferRequestV21,
  isValidNotifyWebPaymentStartedRequestV21,
  isValidRequestBatterySwapRequestV21,
  isValidSetDERControlRequestV21,
  isValidSetDefaultTariffRequestV21,
  isValidUpdateDynamicScheduleRequestV21,
  isValidUsePriorityChargingRequestV21,
  type AdjustPeriodicEventStreamResponseV21,
  type ClearTariffsResponseV21,
  type GetPeriodicEventStreamResponseV21,
  type GetTariffsResponseV21,
  type NotifyWebPaymentStartedResponseV21,
  type RequestBatterySwapResponseV21,
  type UsePriorityChargingRequestV21,
  type UsePriorityChargingResponseV21,
} from "@ocpp-cp-simulator/ocpp/v21/index";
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
import { buildDerControlHandlersV21 } from "./derControlV21";
import {
  handleSetChargingProfileV21,
  handleUpdateDynamicScheduleV21,
} from "./v2xChargingProfileV21";
import {
  handleAfrrSignalV21,
  handleNotifyAllowedEnergyTransferV21,
} from "./v2xMessagesV21";
import { v2xStateOf } from "./v2xStationState";

// Shared actions whose 2.1 payload differs from 2.0.1's.
const V21_SHARED_HANDLERS: Readonly<
  Record<string, V201InboundHandler["handle"]>
> = {
  // 2.1 N02.FR.22: NotifyMonitoringReport carries eventNotificationType.
  GetMonitoringReport: createGetMonitoringReportHandlerV201("v21"),
  // The 2.1 V2X periods and the Dynamic kind, on a station with a
  // bidirectional connector (#1159); the 2.0.1 handler otherwise.
  SetChargingProfile: handleSetChargingProfileV21,
};

// SetDERControl, GetDERControl and ClearDERControl (block R, #1159): a real
// control store on a station whose connectors name DER control types,
// NotSupported otherwise.
const DER_HANDLERS = buildDerControlHandlersV21(
  (ctx) => v2xStateOf(ctx.chargePoint).derControls,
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
    handle: DER_HANDLERS.ClearDERControl,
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
    handle: DER_HANDLERS.GetDERControl,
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
