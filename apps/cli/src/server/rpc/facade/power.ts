import { type Params, type RpcCall } from "@ocpp-cp-simulator/contracts/index";
import type { AutoMeterValueConfig } from "@ocpp-cp-simulator/core/cp/domain/connector/MeterValueCurve";
import { type EVSettings } from "@ocpp-cp-simulator/core/cp/domain/connector/EVSettings";
import {
  hasStatusNotificationOptions,
  type StatusNotificationOptions,
} from "@ocpp-cp-simulator/core/cp/domain/types/OcppTypes";
import type { AutoTrafficConfig } from "@ocpp-cp-simulator/core/cp/domain/connector/AutoTraffic";
import {
  requireChargePointSnapshot,
  runFacadeOperation,
} from "../facadeErrors";
import { stripUndefined } from "../cpProvisioning";
import type { RegistryChargePointService } from "../../RegistryChargePointService";
import { handled, type FacadeDispatchResult } from "./shared";

/** Facade RPCs: connector, EV and meter control. Moved verbatim from facadeCpCommands.ts. */
type PowerCall = Extract<
  RpcCall,
  {
    method:
      | "update_connector_status"
      | "ev_disconnected"
      | "ev_plug_in"
      | "ev_ready"
      | "set_meter_value"
      | "send_meter_value"
      | "remove_connector"
      | "set_ev_settings"
      | "get_ev_settings"
      | "set_auto_traffic_config"
      | "get_auto_traffic_config"
      | "set_auto_meter_config"
      | "get_auto_meter_config"
      | "set_auto_reset_to_available"
      | "set_mode"
      | "set_soc"
      | "set_soc_meter_sync";
  }
>;

export async function dispatchPowerCommand(
  chargePointService: RegistryChargePointService,
  call: PowerCall,
  id: string,
): Promise<FacadeDispatchResult> {
  switch (call.method) {
    case "update_connector_status": {
      const { params } = call;
      await runFacadeOperation(() =>
        chargePointService.sendStatusNotification(
          id,
          params.connector,
          params.status,
          readStatusNotificationOptions(params),
        ),
      );
      return handled(undefined);
    }
    case "ev_disconnected": {
      const { params } = call;
      await runFacadeOperation(() =>
        chargePointService.evDisconnected(id, params.connector),
      );
      return handled(undefined);
    }
    case "ev_plug_in": {
      const { params } = call;
      await runFacadeOperation(() =>
        chargePointService.evPlugIn(id, params.connector),
      );
      return handled(undefined);
    }
    case "ev_ready": {
      const { params } = call;
      await runFacadeOperation(() =>
        chargePointService.evSetReady(id, params.connector, params.ready),
      );
      return handled(undefined);
    }
    case "set_meter_value": {
      const { params } = call;
      await runFacadeOperation(() =>
        chargePointService.setMeterValue(id, params.connector, params.value),
      );
      return handled(undefined);
    }
    case "send_meter_value": {
      const { params } = call;
      await runFacadeOperation(() =>
        chargePointService.sendMeterValue(id, params.connector, params.context),
      );
      return handled(undefined);
    }
    case "remove_connector": {
      const { params } = call;
      const connectorId = params.connector;
      const before = await requireChargePointSnapshot(chargePointService, id);
      await runFacadeOperation(() =>
        chargePointService.removeConnector(id, connectorId),
      );
      const after = await chargePointService.getChargePoint(id);
      return handled({
        removed:
          before.connectors.some((connector) => connector.id === connectorId) &&
          !after?.connectors.some((connector) => connector.id === connectorId),
      });
    }
    case "set_ev_settings": {
      const { params } = call;
      await runFacadeOperation(() =>
        chargePointService.setEVSettings(
          id,
          params.connector,
          params.settings as unknown as EVSettings,
        ),
      );
      return handled(undefined);
    }
    case "get_ev_settings": {
      const { params } = call;
      return handled(
        await runFacadeOperation(() =>
          chargePointService.getEVSettings(id, params.connector),
        ),
      );
    }
    case "set_auto_traffic_config": {
      const { params } = call;
      await runFacadeOperation(() =>
        chargePointService.setAutoTrafficConfig(
          id,
          params.connector,
          params.config as unknown as AutoTrafficConfig,
        ),
      );
      return handled(undefined);
    }
    case "get_auto_traffic_config": {
      const { params } = call;
      return handled(
        await runFacadeOperation(() =>
          chargePointService.getAutoTrafficConfig(id, params.connector),
        ),
      );
    }
    case "set_auto_meter_config": {
      const { params } = call;
      await runFacadeOperation(() =>
        chargePointService.setAutoMeterValueConfig(
          id,
          params.connector,
          params.config as unknown as AutoMeterValueConfig,
        ),
      );
      return handled(undefined);
    }
    case "get_auto_meter_config": {
      const { params } = call;
      return handled(
        await runFacadeOperation(() =>
          chargePointService.getAutoMeterValueConfig(id, params.connector),
        ),
      );
    }
    case "set_auto_reset_to_available": {
      const { params } = call;
      await runFacadeOperation(() =>
        chargePointService.setAutoResetToAvailable(
          id,
          params.connector,
          params.enabled,
        ),
      );
      return handled(undefined);
    }
    case "set_mode": {
      const { params } = call;
      await runFacadeOperation(() =>
        chargePointService.setConnectorMode(id, params.connector, params.mode),
      );
      return handled(undefined);
    }
    case "set_soc": {
      const { params } = call;
      await runFacadeOperation(() =>
        chargePointService.setConnectorSoc(id, params.connector, params.soc),
      );
      return handled(undefined);
    }
    case "set_soc_meter_sync": {
      const { params } = call;
      await runFacadeOperation(() =>
        chargePointService.setConnectorSocMeterSync(
          id,
          params.connector,
          params.enabled,
        ),
      );
      return handled(undefined);
    }
    default:
      return { handled: false };
  }
}

function readStatusNotificationOptions({
  errorCode,
  info,
  vendorErrorCode,
  vendorId,
  timestamp,
  suppressChargingStateTransactionEvent,
  allowInvalidTransition,
}: Params<"update_connector_status">): StatusNotificationOptions | undefined {
  const opts: StatusNotificationOptions = stripUndefined({
    errorCode,
    info,
    vendorErrorCode,
    vendorId,
    timestamp: timestamp === undefined ? undefined : new Date(timestamp),
    suppressChargingStateTransactionEvent,
    allowInvalidTransition,
  });
  return opts.allowInvalidTransition || hasStatusNotificationOptions(opts)
    ? opts
    : undefined;
}
