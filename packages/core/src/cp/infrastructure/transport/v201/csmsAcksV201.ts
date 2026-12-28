// Tier-3 schema-valid responses for the remaining CSMS-initiated 2.0.1 messages; honest non-Accepted statuses reflect features the simulator does not yet implement; deep behavior is a later fidelity phase.
import type {
  CostUpdatedRequest as CostUpdatedRequestV201,
  CostUpdatedResponse as CostUpdatedResponseV201,
  DataTransferResponse as DataTransferResponseV201,
  GetLocalListVersionResponse as GetLocalListVersionResponseV201,
  PublishFirmwareResponse as PublishFirmwareResponseV201,
  SendLocalListRequest as SendLocalListRequestV201,
  SendLocalListResponse as SendLocalListResponseV201,
  SetNetworkProfileRequest as SetNetworkProfileRequestV201,
  SetNetworkProfileResponse as SetNetworkProfileResponseV201,
  UnpublishFirmwareResponse as UnpublishFirmwareResponseV201,
} from "@open-ocpp-stack/ocpp-ts/model/v201";
import type {
  V201HandlerResult,
  V201InboundContext,
} from "./inboundRegistryV201";
import type {
  SendLocalListItem,
  SendLocalListStatus,
} from "../../../domain/auth/LocalAuthList";
import {
  LOCAL_AUTH_LIST_BYTES_PER_MESSAGE_KEY,
  SEND_LOCAL_LIST_MAX_BYTES,
} from "../../../domain/auth/LocalAuthList";
import { LogType } from "../../../shared/Logger";
import type { SendLocalListStatusEnumType } from "@open-ocpp-stack/ocpp-ts/model/v201";

type V201AckHandler = (
  payload: unknown,
  ctx: V201InboundContext,
) => V201HandlerResult;

/**
 * One SendLocalList entry as the list keeps it (D01.FR.15/16): the status as
 * sent, `cacheExpiryDateTime` as the expiry the offline rules check
 * (C13.FR.05/06) and the groupIdToken as the group reservations match
 * (H03.FR.04/07).
 */
function toLocalListItem(
  ad: NonNullable<SendLocalListRequestV201["localAuthorizationList"]>[number],
): SendLocalListItem {
  const info = ad.idTokenInfo;
  return {
    idTag: ad.idToken.idToken,
    idTagInfo: info
      ? {
          status: info.status,
          ...(info.cacheExpiryDateTime !== undefined
            ? { expiryDate: info.cacheExpiryDateTime }
            : {}),
          ...(info.groupIdToken !== undefined
            ? { parentIdTag: info.groupIdToken.idToken }
            : {}),
        }
      : undefined,
  };
}

function toV201SendLocalListStatus(
  s: SendLocalListStatus,
): SendLocalListStatusEnumType {
  switch (s) {
    case "Accepted":
    case "Failed":
    case "VersionMismatch":
      return s;
    case "NotSupported":
      return "Failed";
  }
}

/**
 * B09 SetNetworkProfile: a valid profile is stored in its slot and Accepted
 * (B09.FR.02); an invalid one, or one that lowers the security profile while
 * `AllowSecurityProfileDowngrade` forbids it (B09.FR.04), is Rejected with a
 * reasonCode. The station does not reconnect here. The 2.1 request has the
 * same shape plus optional fields, so one handler serves both.
 */
export const handleSetNetworkProfileAckV201 = ((
  payload: unknown,
  ctx: V201InboundContext,
): V201HandlerResult => {
  const req = payload as SetNetworkProfileRequestV201;
  const verdict = ctx.chargePoint.setNetworkProfile(
    req.configurationSlot,
    req.connectionData,
  );
  return {
    response: verdict.accepted
      ? ({ status: "Accepted" } satisfies SetNetworkProfileResponseV201)
      : ({
          status: "Rejected",
          statusInfo: {
            reasonCode: verdict.reasonCode,
            additionalInfo: verdict.additionalInfo.slice(0, 512),
          },
        } satisfies SetNetworkProfileResponseV201),
  };
}) satisfies V201AckHandler;

export const handleSendLocalListAckV201 = ((
  payload: unknown,
  ctx: V201InboundContext,
): V201HandlerResult => {
  const req = payload as SendLocalListRequestV201;
  const cp = ctx.chargePoint;
  if (!cp.configuration.localAuthListEnabled()) {
    return {
      response: {
        status: "Failed",
      } satisfies SendLocalListResponseV201,
    };
  }

  // D01.FR.11: LocalAuthListCtrlr.BytesPerMessage limits the request, as
  // the payload's JSON in UTF-8.
  const maxBytes =
    cp.configuration.getInteger(LOCAL_AUTH_LIST_BYTES_PER_MESSAGE_KEY) ??
    SEND_LOCAL_LIST_MAX_BYTES;
  const bytes = new TextEncoder().encode(JSON.stringify(req)).length;
  if (bytes > maxBytes) {
    ctx.logger.warn(
      `SendLocalList rejected: ${bytes} bytes > BytesPerMessage ${maxBytes} (D01.FR.11)`,
      LogType.OCPP,
    );
    return {
      response: { status: "Failed" } satisfies SendLocalListResponseV201,
    };
  }

  const limits = {
    localAuthListMaxLength: cp.configuration.localAuthListMaxLength(),
    sendLocalListMaxLength: cp.configuration.sendLocalListMaxLength(),
    // D01.FR.18: versionNumber is greater than 0. A Differential one is never
    // above the current version then, so it keeps VersionMismatch (D01.FR.19).
    lowestFullVersion: 1 as const,
  };
  const items: SendLocalListItem[] | undefined =
    req.localAuthorizationList?.map(toLocalListItem);
  const status =
    req.updateType === "Full"
      ? cp.localAuthListManager.applyFull(req.versionNumber, items, limits)
      : cp.localAuthListManager.applyDifferential(
          req.versionNumber,
          items,
          limits,
        );

  return {
    response: {
      status: toV201SendLocalListStatus(status),
    } satisfies SendLocalListResponseV201,
  };
}) satisfies V201AckHandler;

/**
 * N01 GetLog.req (#345): translation only. The `default.logs` behavior of the
 * charger engine accepts it with a filename and remembers the `requestId` for
 * the LogStatusNotification reports the control plane drives; nothing is
 * uploaded.
 */
export const handleGetLogAckV201 = ((
  payload: unknown,
  ctx: V201InboundContext,
): V201HandlerResult => {
  const { response, effect } = ctx.chargePoint.engine.runDefault(
    "GetLog",
    payload,
  );
  return { response, ...(effect ? { afterResult: effect } : {}) };
}) satisfies V201AckHandler;

export const handleDataTransferAckV201 = (() => ({
  response: {
    status: "UnknownVendorId",
  } satisfies DataTransferResponseV201,
})) satisfies V201AckHandler;

/** L03 PublishFirmware.req is for a Local Controller that serves firmware to
 *  the stations behind it. This simulated station is not one, so the request
 *  is refused — and PublishFirmwareStatusNotification is never sent (#345). */
export const handlePublishFirmwareAckV201 = (() => ({
  response: {
    status: "Rejected",
    statusInfo: {
      reasonCode: "NotLocalController",
      additionalInfo:
        "The simulated station is not a Local Controller and publishes no firmware",
    },
  } satisfies PublishFirmwareResponseV201,
})) satisfies V201AckHandler;

export const handleUnpublishFirmwareAckV201 = (() => ({
  response: {
    status: "NoFirmware",
  } satisfies UnpublishFirmwareResponseV201,
})) satisfies V201AckHandler;

/**
 * L01 UpdateFirmware.req (#345): translation only. The `default.firmware`
 * behavior of the charger engine accepts the request and remembers its
 * `requestId`; nothing is downloaded, and the reports that follow are driven
 * over the control plane (`firmware_status_notification`). A user behavior
 * can opt in to a status train.
 */
export const handleUpdateFirmwareAckV201 = ((
  payload: unknown,
  ctx: V201InboundContext,
): V201HandlerResult => {
  const { response, effect } = ctx.chargePoint.engine.runDefault(
    "UpdateFirmware",
    payload,
  );
  return { response, ...(effect ? { afterResult: effect } : {}) };
}) satisfies V201AckHandler;

export const handleGetLocalListVersionAckV201 = ((
  _payload?: unknown,
  ctx?: V201InboundContext,
): V201HandlerResult => {
  if (ctx === undefined) {
    return {
      response: {
        versionNumber: 0,
      } satisfies GetLocalListVersionResponseV201,
    };
  }

  const cp = ctx.chargePoint;
  // D02.FR.03: without LocalAuthListEnabled the answer is 0, "no Local
  // Authorization List". (-1 is the 1.6 convention, 1.6 §5.10.)
  if (!cp.configuration.localAuthListEnabled()) {
    return {
      response: {
        versionNumber: 0,
      } satisfies GetLocalListVersionResponseV201,
    };
  }

  return {
    response: {
      versionNumber: cp.localAuthListManager.getVersion(),
    } satisfies GetLocalListVersionResponseV201,
  };
}) satisfies V201AckHandler;

/**
 * I02: the CSMS's running cost of a transaction. The answer is always the
 * empty CostUpdatedResponse (I02.FR.02; it has no status), for an unknown
 * transaction too; the display keeps the cost (I02.FR.03) or reports the
 * unknown transaction. Without a context (unit tests) only the answer.
 */
export const handleCostUpdatedAckV201 = ((
  payload?: unknown,
  ctx?: V201InboundContext,
) => {
  const request = payload as CostUpdatedRequestV201 | undefined;
  if (request !== undefined && ctx !== undefined) {
    ctx.chargePoint.tariffCost?.noteCostUpdated(
      request.transactionId,
      request.totalCost,
    );
  }
  return { response: {} satisfies CostUpdatedResponseV201 };
}) satisfies V201AckHandler;
