import type { CallHandler, HandlerContext } from "../MessageHandlerRegistry";
import type {
  GetLocalListVersionRequestV16,
  GetLocalListVersionResponseV16,
  SendLocalListRequestV16,
  SendLocalListResponseV16,
} from "@ocpp-cp-simulator/ocpp/index";
import { LogType } from "../../../../shared/Logger";
import type { SendLocalListItem } from "../../../../domain/auth/LocalAuthList";

/**
 * `LocalAuthListEnabled` defaults to `true` when missing (the key is
 * seeded by defaultConfiguration, but defending against a configuration
 * delete is cheap).
 */
function isFeatureEnabled(context: HandlerContext): boolean {
  return context.chargePoint.configuration.localAuthListEnabled();
}

function maxListLength(context: HandlerContext): number {
  return context.chargePoint.configuration.localAuthListMaxLength();
}

function maxSendLength(context: HandlerContext): number {
  return context.chargePoint.configuration.sendLocalListMaxLength();
}

/**
 * §6.10 GetLocalListVersion.req — returns the current list version, or
 * `-1` when LocalAuthListManagement is disabled in Configuration.
 */
export class GetLocalListVersionHandler implements CallHandler<
  GetLocalListVersionRequestV16,
  GetLocalListVersionResponseV16
> {
  handle(
    _payload: GetLocalListVersionRequestV16,
    context: HandlerContext,
  ): GetLocalListVersionResponseV16 {
    if (!isFeatureEnabled(context)) {
      context.logger.info(
        "GetLocalListVersion: LocalAuthListEnabled=false, returning -1",
        LogType.OCPP,
      );
      return { listVersion: -1 };
    }
    const listVersion = context.chargePoint.localAuthListManager.getVersion();
    context.logger.info(`GetLocalListVersion → ${listVersion}`, LogType.OCPP);
    return { listVersion };
  }
}

/**
 * §6.18 SendLocalList.req — Full replaces the entire list; Differential
 * upserts entries (and deletes those whose `idTagInfo` is omitted). The
 * CP returns `NotSupported` when LocalAuthListManagement is disabled.
 */
export class SendLocalListHandler implements CallHandler<
  SendLocalListRequestV16,
  SendLocalListResponseV16
> {
  handle(
    payload: SendLocalListRequestV16,
    context: HandlerContext,
  ): SendLocalListResponseV16 {
    if (!isFeatureEnabled(context)) {
      context.logger.warn(
        "SendLocalList: LocalAuthListEnabled=false → NotSupported",
        LogType.OCPP,
      );
      return { status: "NotSupported" };
    }
    const limits = {
      localAuthListMaxLength: maxListLength(context),
      sendLocalListMaxLength: maxSendLength(context),
    };
    // ts-ocpp permits unknown extra fields on idTagInfo via [k: string]:
    // unknown. Narrow to the subset the manager actually reads — runtime
    // shape matches because idTag is a top-level required field and
    // status lives at the documented path.
    const items = payload.localAuthorizationList as
      SendLocalListItem[] | undefined;

    // §5.10: GetLocalListVersion answers 0 for an empty list and -1 when
    // the list is not supported; errata 3.52: SendLocalList uses neither.
    // A negative version, or entries under version 0, would make that
    // answer contradict the list, so the list stays as it was. A
    // Differential one is never above the current version (>= 0) and keeps
    // its VersionMismatch (§6.42).
    const entries = (items ?? []).filter((i) => i.idTagInfo).length;
    if (
      payload.updateType === "Full" &&
      (payload.listVersion < 0 || (payload.listVersion === 0 && entries > 0))
    ) {
      context.logger.warn(
        `SendLocalList (${payload.updateType}, version=${payload.listVersion}, entries=${entries}) → Failed: GetLocalListVersion would contradict the list (§5.10, errata 3.52)`,
        LogType.OCPP,
      );
      return { status: "Failed" };
    }

    const manager = context.chargePoint.localAuthListManager;
    const status =
      payload.updateType === "Full"
        ? manager.applyFull(payload.listVersion, items, limits)
        : manager.applyDifferential(payload.listVersion, items, limits);

    context.logger.info(
      `SendLocalList (${payload.updateType}, version=${payload.listVersion}, items=${items?.length ?? 0}) → ${status}`,
      LogType.OCPP,
    );
    return { status };
  }
}
