import { describe, expect, it } from "vitest";
import { OCPPStatus } from "@ocpp-cp-simulator/core/cp/domain/types/OcppTypes";
import {
  ScenarioFlowNodeType,
  ScenarioNodeType,
  type CallResponseNodeData,
  type CancelReservationNodeData,
  type CertQuirksNodeData,
  type ChoiceNodeData,
  type ConfigSetNodeData,
  type ConnectionTriggerNodeData,
  type ConnectorPlugNodeData,
  type CsmsCallTriggerNodeData,
  type DataTransferNodeData,
  type DelayNodeData,
  type ExternalLimitNodeData,
  type FrameRuleNodeData,
  type StationOptionNodeData,
  type InboundPolicyNodeData,
  type JoinNodeData,
  type MeterValueNodeData,
  type NotificationNodeData,
  type NotifyNodeData,
  type OcppCallNodeData,
  type RawFrameNodeData,
  type RemoteStartTriggerNodeData,
  type RemoteStopTriggerNodeData,
  type ReservationTriggerNodeData,
  type ReserveNowNodeData,
  type ResponseOverrideNodeData,
  type ScenarioNodeData,
  type SetStateNodeData,
  type StartNodeData,
  type StatusChangeNodeData,
  type StatusNotificationNodeData,
  type StatusTriggerNodeData,
  type SwitchNodeData,
  type TransactionNodeData,
  type UnlockOutcomeNodeData,
  type UseBehaviorNodeData,
  type EvReadyNodeData,
  type PresentTokenNodeData,
  type PowerCycleNodeData,
  type NetworkFaultNodeData,
  type ModemNodeData,
  type SetVehicleNodeData,
} from "@ocpp-cp-simulator/core/cp/application/scenario/ScenarioTypes";
import { NODE_FORM_REGISTRY } from "../forms/nodeFormRegistry";

/**
 * Opening a node in the editor and saving it unchanged must keep every field
 * the file format defines. Each sample below sets EVERY field of its node data
 * type (`satisfies Required<...>`), so a field added to a type fails the type
 * check here until it is listed, and then fails the round trip until the form
 * conversion carries it.
 */
const base = { label: "Node", description: "described" };

const FULL: Record<ScenarioNodeType | ScenarioFlowNodeType, ScenarioNodeData> =
  {
    [ScenarioNodeType.STATUS_CHANGE]: {
      ...base,
      status: OCPPStatus.Preparing,
      allowInvalidTransition: true,
    } satisfies Required<StatusChangeNodeData>,
    [ScenarioNodeType.TRANSACTION]: {
      ...base,
      action: "start",
      tagId: "TAG-1",
      batteryCapacityKwh: 60,
      initialSoc: 20,
      stopReason: "EVDisconnected",
      idTokenType: "ISO14443",
      ifNoTransaction: "skip",
    } satisfies Required<TransactionNodeData>,
    [ScenarioNodeType.METER_VALUE]: {
      ...base,
      value: 2500,
      sendMessage: true,
      autoIncrement: true,
      outputKw: 44,
      maxChargeKwh: 18,
      incrementInterval: 5,
      incrementAmount: 61.11,
      stopMode: "evSettings",
      maxTime: 120,
      maxValue: 18000,
      useCurve: true,
      curvePoints: [
        { time: 0, value: 0 },
        { time: 30, value: 5000 },
      ],
      autoCalculateInterval: false,
      ifNoTransaction: "skip",
    } satisfies Required<MeterValueNodeData>,
    [ScenarioNodeType.DELAY]: {
      ...base,
      delaySeconds: 3,
      until: "2030-01-01T00:00:00Z",
      jitterSeconds: 1.5,
    } satisfies Required<DelayNodeData>,
    [ScenarioNodeType.NOTIFICATION]: {
      ...base,
      messageType: "Heartbeat",
      payload: { a: 1 },
    } satisfies Required<NotificationNodeData>,
    [ScenarioNodeType.CONNECTOR_PLUG]: {
      ...base,
      action: "plugout",
    } satisfies Required<ConnectorPlugNodeData>,
    [ScenarioNodeType.REMOTE_START_TRIGGER]: {
      ...base,
      timeout: 30,
      hook: "remote_start",
    } satisfies Required<RemoteStartTriggerNodeData>,
    [ScenarioNodeType.REMOTE_STOP_TRIGGER]: {
      ...base,
      timeout: 30,
      hook: "remote_stop",
    } satisfies Required<RemoteStopTriggerNodeData>,
    [ScenarioNodeType.STATUS_TRIGGER]: {
      ...base,
      targetStatus: OCPPStatus.Charging,
      timeout: 30,
    } satisfies Required<StatusTriggerNodeData>,
    [ScenarioNodeType.RESERVE_NOW]: {
      ...base,
      expiryMinutes: 10,
      idTag: "TAG-1",
      parentIdTag: "PARENT",
      reservationId: 7,
    } satisfies Required<ReserveNowNodeData>,
    [ScenarioNodeType.CANCEL_RESERVATION]: {
      ...base,
      reservationId: 7,
    } satisfies Required<CancelReservationNodeData>,
    [ScenarioNodeType.RESERVATION_TRIGGER]: {
      ...base,
      timeout: 30,
      hook: "reserve_now",
    } satisfies Required<ReservationTriggerNodeData>,
    [ScenarioNodeType.START]: {
      ...base,
      triggerOn: "status",
      targetStatus: OCPPStatus.Available,
    } satisfies Required<StartNodeData>,
    [ScenarioNodeType.END]: { ...base },
    [ScenarioNodeType.STATUS_NOTIFICATION]: {
      ...base,
      status: OCPPStatus.Faulted,
      errorCode: "GroundFailure",
      info: "info",
      vendorErrorCode: "V1",
      vendorId: "Vendor",
      connectorId: 2,
    } satisfies Required<StatusNotificationNodeData>,
    [ScenarioNodeType.UNLOCK_OUTCOME]: {
      ...base,
      outcome: "UnlockFailed",
    } satisfies Required<UnlockOutcomeNodeData>,
    [ScenarioNodeType.CONFIG_SET]: {
      ...base,
      key: "HeartbeatInterval",
      value: "30",
      failIfRefused: true,
    } satisfies Required<ConfigSetNodeData>,
    [ScenarioNodeType.DATA_TRANSFER]: {
      ...base,
      vendorId: "Vendor",
      messageId: "m",
      data: "d",
    } satisfies Required<DataTransferNodeData>,
    [ScenarioNodeType.CSMS_CALL_TRIGGER]: {
      ...base,
      action: "Reset",
      timeout: 30,
      payload: { type: "Soft" },
      hook: "reset_soft",
      connectorId: 1,
      evseId: 1,
      behavior: "replace",
      onBusy: {
        kind: "error",
        payload: { a: 1 },
        errorCode: "GenericError",
        errorDescription: "busy",
      },
    } satisfies Required<CsmsCallTriggerNodeData>,
    [ScenarioNodeType.RESPONSE_OVERRIDE]: {
      ...base,
      action: "RemoteStartTransaction",
      status: "Rejected",
      mode: "callError",
      errorCode: "InternalError",
      errorDescription: "no",
      errorDetails: { a: 1 },
      payload: { status: "Rejected" },
      frame: '[3,"x",{}]',
      delayMs: 100,
      times: 2,
      persistent: true,
    } satisfies Required<ResponseOverrideNodeData>,
    [ScenarioNodeType.INBOUND_POLICY]: {
      ...base,
      action: "Reset",
      policy: "callerror",
      errorCode: "NotSupported",
      errorDescription: "no",
    } satisfies Required<InboundPolicyNodeData>,
    [ScenarioNodeType.CERT_QUIRKS]: {
      ...base,
      mode: "set",
      preset: "octt",
      csrKeyAlgorithm: "RSA",
      csrPemLineEndings: "crlf",
      requiredCertificateSignatureAlgorithms: ["ECDSA"],
      hiddenConfigurationKeys: ["Key"],
      renewBeforeExpirySeconds: 3600,
    } satisfies Required<CertQuirksNodeData>,
    [ScenarioNodeType.CONNECTION_TRIGGER]: {
      ...base,
      event: "disconnected",
      timeout: 30,
    } satisfies Required<ConnectionTriggerNodeData>,
    [ScenarioNodeType.OCPP_CALL]: {
      ...base,
      action: "Heartbeat",
      payload: { a: 1 },
      skipValidation: true,
      applyResponse: true,
      withinMs: 500,
      messageType: "send",
    } satisfies Required<OcppCallNodeData>,
    [ScenarioNodeType.RAW_FRAME]: {
      ...base,
      frame: '[2,"raw-1","Heartbeat",{',
      waitMs: 1500,
    } satisfies Required<RawFrameNodeData>,
    [ScenarioNodeType.STATION_REBOOT]: { ...base },
    [ScenarioNodeType.EXTERNAL_LIMIT]: {
      ...base,
      action: "set",
      connectorId: 2,
      source: "site-ems",
      maxPowerW: 6000,
      maxCurrentA: 16,
      side: "vehicle",
      ttlMs: 60000,
      limitSource: "SO",
      gridCritical: true,
    } satisfies Required<ExternalLimitNodeData>,
    [ScenarioNodeType.FRAME_RULE]: {
      ...base,
      action: "release",
      ruleId: "hold-1",
      rules: [
        { when: { on: "sent:Heartbeat", nth: 2 }, do: "delay", forMs: 500 },
      ],
    } satisfies Required<FrameRuleNodeData>,
    [ScenarioNodeType.STATION_OPTION]: {
      ...base,
      action: "set",
      option: "meter.decimalSeparator",
      value: ",",
    } satisfies Required<StationOptionNodeData>,
    [ScenarioNodeType.CALL_RESPONSE]: {
      ...base,
      kind: "result",
      payload: { a: 1 },
      errorCode: "GenericError",
      errorDescription: "d",
      skipValidation: true,
    } satisfies Required<CallResponseNodeData>,
    [ScenarioNodeType.USE_BEHAVIOR]: {
      ...base,
      behaviorId: "b",
      params: { a: 1 },
      // `mode: "use"` is the default and is not written back; "disable" has
      // its own test below.
    } satisfies Required<Omit<UseBehaviorNodeData, "mode">>,
    [ScenarioNodeType.NOTIFY]: {
      ...base,
      kind: "logStatus",
      status: "Uploading",
      requestId: 3,
    } satisfies Required<NotifyNodeData>,
    [ScenarioNodeType.SWITCH]: {
      ...base,
      value: { $from: "connector.status" },
      cases: ["Available"],
    } satisfies Required<SwitchNodeData>,
    [ScenarioNodeType.CHOICE]: {
      ...base,
      options: [{ weight: 2, label: "a" }, {}],
    } satisfies Required<ChoiceNodeData>,
    [ScenarioNodeType.SET_STATE]: {
      ...base,
      key: "k",
      value: { n: [1] },
    } satisfies Required<SetStateNodeData>,
    [ScenarioFlowNodeType.PARALLEL]: { ...base },
    [ScenarioFlowNodeType.JOIN]: {
      ...base,
      mode: "any",
    } satisfies Required<JoinNodeData>,
    // Schema 1.16: no form yet; every field passes through.
    [ScenarioNodeType.EV_READY]: {
      ...base,
      ready: false,
    } satisfies Required<EvReadyNodeData>,
    [ScenarioNodeType.PRESENT_TOKEN]: {
      ...base,
      tagId: "TAG-1",
      idTokenType: "KeyCode",
    } satisfies Required<PresentTokenNodeData>,
    [ScenarioNodeType.POWER_CYCLE]: {
      ...base,
      restoreAfterMs: 2000,
      transactions: "end",
      txResumptionTimeoutSeconds: 60,
    } satisfies Required<PowerCycleNodeData>,
    [ScenarioNodeType.NETWORK_FAULT]: {
      ...base,
      action: "trigger",
      ruleId: "cut",
    } satisfies Required<NetworkFaultNodeData>,
    [ScenarioNodeType.MODEM]: {
      ...base,
      command: "replace_sim",
      sim: { iccid: "8981100000000000001", subscription: "active" },
      networkInterface: "cellular",
      reporting: "iccid",
    } satisfies Required<ModemNodeData>,
    [ScenarioNodeType.SET_VEHICLE]: {
      ...base,
      settings: { maxChargingPowerKw: 7.4, targetSoc: 80 },
    } satisfies Required<SetVehicleNodeData>,
  };

describe("node forms keep every field of a node on open and save", () => {
  it("has a sample for every node type", () => {
    expect(Object.keys(FULL).sort()).toEqual(
      Object.keys(NODE_FORM_REGISTRY).sort(),
    );
  });

  // A disabled behavior carries no params by design (the run refuses them).
  it("keeps a disabled useBehavior node", () => {
    const entry = NODE_FORM_REGISTRY[ScenarioNodeType.USE_BEHAVIOR];
    const data = { ...base, behaviorId: "b", mode: "disable" } as const;
    expect(entry.formToNodeData(entry.nodeDataToForm(data))).toEqual(data);
  });

  // A raw frame is sent as written: text that is not JSON, and a wait the
  // editor cannot show as valid, must survive open and save unchanged.
  it("keeps a raw frame's text and an out-of-range wait as authored", () => {
    const entry = NODE_FORM_REGISTRY[ScenarioNodeType.RAW_FRAME];
    const data = { ...base, frame: "not json {", waitMs: 99999 };
    expect(entry.formToNodeData(entry.nodeDataToForm(data))).toEqual(data);
    const bare = { ...base, frame: "" };
    expect(entry.formToNodeData(entry.nodeDataToForm(bare))).toEqual(bare);
  });

  // The 2.x actions are not in the lists the forms offer; saving must not
  // rewrite them into another action.
  it.each([
    [ScenarioNodeType.CSMS_CALL_TRIGGER, { action: "RequestStartTransaction" }],
    [
      ScenarioNodeType.RESPONSE_OVERRIDE,
      { action: "RequestStopTransaction", status: "Rejected" },
    ],
    [
      ScenarioNodeType.INBOUND_POLICY,
      { action: "RequestStartTransaction", policy: "ignore" },
    ],
  ])("%s keeps an action outside the form's list", (type, fields) => {
    const entry = NODE_FORM_REGISTRY[type];
    const data = { ...base, ...fields } as unknown as ScenarioNodeData;
    expect(entry.formToNodeData(entry.nodeDataToForm(data))).toMatchObject(
      fields,
    );
  });

  it.each(Object.entries(FULL))("%s", (type, data) => {
    const entry =
      NODE_FORM_REGISTRY[type as ScenarioNodeType | ScenarioFlowNodeType];
    expect(entry.formToNodeData(entry.nodeDataToForm(data))).toEqual(data);
  });
});
