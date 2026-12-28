import { executeFrameRule } from "./frameRule";
import { executeStationOption } from "./stationOption";
import type {
  ScenarioNode,
  CallResponseNodeData,
  CancelReservationNodeData,
  CertQuirksNodeData,
  ChoiceNodeData,
  ConfigSetNodeData,
  ConnectionTriggerNodeData,
  ConnectorPlugNodeData,
  CsmsCallTriggerNodeData,
  DataTransferNodeData,
  DelayNodeData,
  ExternalLimitNodeData,
  FrameRuleNodeData,
  StationOptionNodeData,
  InboundPolicyNodeData,
  MeterValueNodeData,
  NotificationNodeData,
  NotifyNodeData,
  OcppCallNodeData,
  RawFrameNodeData,
  RemoteStartTriggerNodeData,
  RemoteStopTriggerNodeData,
  ReservationTriggerNodeData,
  ReserveNowNodeData,
  ResponseOverrideNodeData,
  SetStateNodeData,
  StatusChangeNodeData,
  StatusNotificationNodeData,
  StatusTriggerNodeData,
  SwitchNodeData,
  TransactionNodeData,
  UnlockOutcomeNodeData,
  UseBehaviorNodeData,
  EvReadyNodeData,
  PresentTokenNodeData,
  PowerCycleNodeData,
  NetworkFaultNodeData,
  ModemNodeData,
  SetVehicleNodeData,
} from "../ScenarioTypes";
import { ScenarioFlowNodeType, ScenarioNodeType } from "../ScenarioTypes";
import type { Flow, NodeRunContext } from "./context";
import { unresolvedFromMessage, unresolvedFromPath } from "./fromPositions";
import {
  executeCertQuirks,
  executeInboundPolicy,
  executeResponseOverride,
} from "./policies";
import { executeMeterValue } from "./meterValue";
import {
  executeChoice,
  executeNotify,
  executeSetState,
  executeSwitch,
} from "./branching";
import {
  executeCallResponse,
  executeConfigSet,
  executeDataTransfer,
  executeExternalLimit,
  executeOcppCall,
  executeRawFrame,
  executeStationReboot,
  executeStatusNotification,
  executeUnlockOutcome,
  executeUseBehavior,
} from "./calls";
import {
  executeEvReady,
  executeModem,
  executeNetworkFault,
  executePowerCycle,
  executePresentToken,
  executeSetVehicle,
} from "./stationVerbs";
import {
  executeConnectorPlug,
  executeDelay,
  executeNotification,
  executeStatusChange,
  executeTransaction,
} from "./transaction";
import {
  executeCancelReservation,
  executeConnectionTrigger,
  executeCsmsCallTrigger,
  executeRemoteStartTrigger,
  executeRemoteStopTrigger,
  executeReservationTrigger,
  executeReserveNow,
  executeStatusTrigger,
} from "./triggers";

/**
 * Execute a single node
 */
export async function executeNode(
  ctx: NodeRunContext,
  node: ScenarioNode,
  flow: Flow,
): Promise<void> {
  // Log node execution
  const nodeLabel = node.data?.label || node.id;
  ctx.callbacks.log?.(
    `[${ctx.scenario.name}] Executing node: ${nodeLabel} (${node.type})`,
    "debug",
  );

  // A `$from` where the node does not resolve it used to reach the station
  // as the object itself; fail instead.
  const unresolved = unresolvedFromPath(node.type, node.data);
  if (unresolved !== undefined) {
    throw new Error(unresolvedFromMessage(String(node.type), unresolved));
  }

  switch (node.type) {
    case ScenarioNodeType.STATUS_CHANGE:
      await executeStatusChange(
        ctx,
        node.id,
        node.data as StatusChangeNodeData,
      );
      break;

    case ScenarioNodeType.TRANSACTION:
      await executeTransaction(ctx, node.data as TransactionNodeData);
      break;

    case ScenarioNodeType.METER_VALUE:
      await executeMeterValue(
        ctx,
        node.id,
        node.data as MeterValueNodeData,
        flow.scope,
      );
      break;

    case ScenarioNodeType.DELAY:
      await executeDelay(ctx, node.id, node.data as DelayNodeData, flow.scope);
      break;

    case ScenarioNodeType.NOTIFICATION:
      await executeNotification(ctx, node.data as NotificationNodeData);
      break;

    case ScenarioNodeType.CONNECTOR_PLUG:
      await executeConnectorPlug(ctx, node.data as ConnectorPlugNodeData);
      break;

    case ScenarioNodeType.REMOTE_START_TRIGGER:
      await executeRemoteStartTrigger(
        ctx,
        node.id,
        node.data as RemoteStartTriggerNodeData,
        flow,
      );
      break;

    case ScenarioNodeType.REMOTE_STOP_TRIGGER:
      await executeRemoteStopTrigger(
        ctx,
        node.id,
        node.data as RemoteStopTriggerNodeData,
        flow,
      );
      break;

    case ScenarioNodeType.STATUS_TRIGGER:
      await executeStatusTrigger(
        ctx,
        node.id,
        node.data as StatusTriggerNodeData,
        flow,
      );
      break;

    case ScenarioNodeType.RESERVE_NOW:
      await executeReserveNow(ctx, node.data as ReserveNowNodeData);
      break;

    case ScenarioNodeType.CANCEL_RESERVATION:
      await executeCancelReservation(
        ctx,
        node.data as CancelReservationNodeData,
      );
      break;

    case ScenarioNodeType.RESERVATION_TRIGGER:
      await executeReservationTrigger(
        ctx,
        node.id,
        node.data as ReservationTriggerNodeData,
        flow,
      );
      break;

    case ScenarioNodeType.CSMS_CALL_TRIGGER:
      await executeCsmsCallTrigger(
        ctx,
        node.id,
        node.data as CsmsCallTriggerNodeData,
        flow,
      );
      break;

    case ScenarioNodeType.STATUS_NOTIFICATION:
      await executeStatusNotification(
        ctx,
        node.data as StatusNotificationNodeData,
      );
      break;

    case ScenarioNodeType.UNLOCK_OUTCOME:
      await executeUnlockOutcome(ctx, node.data as UnlockOutcomeNodeData);
      break;

    case ScenarioNodeType.RESPONSE_OVERRIDE:
      await executeResponseOverride(ctx, node.data as ResponseOverrideNodeData);
      break;

    case ScenarioNodeType.INBOUND_POLICY:
      await executeInboundPolicy(ctx, node.data as InboundPolicyNodeData);
      break;

    case ScenarioNodeType.CERT_QUIRKS:
      await executeCertQuirks(ctx, node.data as CertQuirksNodeData);
      break;

    case ScenarioNodeType.CONFIG_SET:
      await executeConfigSet(ctx, node.data as ConfigSetNodeData);
      break;

    case ScenarioNodeType.DATA_TRANSFER:
      await executeDataTransfer(ctx, node.data as DataTransferNodeData);
      break;

    case ScenarioNodeType.OCPP_CALL:
      await executeOcppCall(ctx, node.data as OcppCallNodeData, flow);
      break;

    case ScenarioNodeType.RAW_FRAME:
      await executeRawFrame(ctx, node.id, node.data as RawFrameNodeData, flow);
      break;

    case ScenarioNodeType.STATION_REBOOT:
      executeStationReboot(ctx);
      break;

    case ScenarioNodeType.FRAME_RULE:
      executeFrameRule(ctx, node.data as FrameRuleNodeData);
      break;

    case ScenarioNodeType.STATION_OPTION:
      executeStationOption(ctx, node.data as StationOptionNodeData);
      break;

    case ScenarioNodeType.EXTERNAL_LIMIT:
      executeExternalLimit(ctx, node.data as ExternalLimitNodeData);
      break;

    case ScenarioNodeType.CALL_RESPONSE:
      await executeCallResponse(ctx, node.data as CallResponseNodeData, flow);
      break;

    case ScenarioNodeType.USE_BEHAVIOR:
      executeUseBehavior(ctx, node.id, node.data as UseBehaviorNodeData);
      break;

    case ScenarioNodeType.NOTIFY:
      executeNotify(ctx, node.data as NotifyNodeData, flow);
      break;

    case ScenarioNodeType.SWITCH:
      executeSwitch(ctx, node.data as SwitchNodeData, flow);
      break;

    case ScenarioNodeType.CHOICE:
      executeChoice(ctx, node.data as ChoiceNodeData, flow);
      break;

    case ScenarioNodeType.SET_STATE:
      executeSetState(ctx, node.data as SetStateNodeData, flow);
      break;

    case ScenarioNodeType.CONNECTION_TRIGGER:
      await executeConnectionTrigger(
        ctx,
        node.id,
        node.data as ConnectionTriggerNodeData,
        flow,
      );
      break;

    // Schema 1.16: station verbs over existing control-plane operations.
    case ScenarioNodeType.EV_READY:
      executeEvReady(ctx, node.data as EvReadyNodeData);
      break;

    case ScenarioNodeType.PRESENT_TOKEN:
      executePresentToken(ctx, node.data as PresentTokenNodeData);
      break;

    case ScenarioNodeType.POWER_CYCLE:
      executePowerCycle(ctx, node.data as PowerCycleNodeData);
      break;

    case ScenarioNodeType.NETWORK_FAULT:
      executeNetworkFault(ctx, node.data as NetworkFaultNodeData);
      break;

    case ScenarioNodeType.MODEM:
      executeModem(ctx, node.data as ModemNodeData);
      break;

    case ScenarioNodeType.SET_VEHICLE:
      await executeSetVehicle(ctx, node.data as SetVehicleNodeData);
      break;

    // Schema 1.9: control flow only; the walk forks and meets.
    case ScenarioFlowNodeType.PARALLEL:
    case ScenarioFlowNodeType.JOIN:
      break;

    default:
      // Loads refuse an unknown type (`loadableScenario.ts`); a graph handed
      // to the executor in memory keeps the tolerant contract.
      console.warn(`Unknown node type: ${node.type}`);
  }
}
