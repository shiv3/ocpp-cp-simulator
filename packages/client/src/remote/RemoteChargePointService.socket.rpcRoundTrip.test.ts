import { beforeEach, describe, expect, it, vi } from "vitest";

import { OCPPStatus } from "@ocpp-cp-simulator/core/cp/domain/types/OcppTypes";

vi.mock("socket.io-client", async () => {
  const { socketMockState } = await import("./__tests__/socketTestKit");
  return { io: socketMockState.io };
});

import { RemoteChargePointService } from "./RemoteChargePointService";
import {
  resetSocketMock,
  type RemoteReachCase,
  autoMeterConfig,
  connectorWire,
  cpItem,
  evSettings,
  flush,
  isPromiseLike,
  latestSocket,
  scenarioDefinition,
  socketMockState,
  statusWire,
  subscribeResult,
} from "./__tests__/socketTestKit";

beforeEach(resetSocketMock);

describe("RemoteChargePointService socket.io rpc", () => {
  it("round-trips every wire-meaningful port method through the Remote adapter", async () => {
    const definition = scenarioDefinition("reach-definition");
    const definitionTwo = scenarioDefinition("reach-definition-two");
    const autoMeter = autoMeterConfig();
    const ev = evSettings();
    const statusWithConnector = {
      ...statusWire("cp-1"),
      connectors: [
        connectorWire(1, {
          evSettings: ev,
          autoMeterValueConfig: autoMeter as unknown as Record<string, unknown>,
          chargingProfiles: [{ id: 99 }],
        }),
      ],
    };

    const cases: RemoteReachCase[] = [
      {
        name: "listChargePoints",
        invoke: (service) => service.listChargePoints(),
        expected: [{ method: "cp.list", params: {} }],
        results: [[cpItem("cp-1")]],
      },
      {
        name: "getChargePoint",
        invoke: (service) => service.getChargePoint("cp-1"),
        expected: [{ cpId: "cp-1", method: "status", params: {} }],
        results: [statusWire("cp-1")],
      },
      {
        name: "createChargePoint",
        invoke: (service) =>
          service.createChargePoint({
            cpId: "cp-new",
            wsUrl: "ws://example.test/ocpp",
            connectors: 1,
            vendor: "Vendor",
            model: "Model",
            basicAuth: { username: "user", password: "secret" },
          }),
        expected: [
          {
            method: "cp.create",
            params: {
              cpId: "cp-new",
              wsUrl: "ws://example.test/ocpp",
              connectors: 1,
              vendor: "Vendor",
              model: "Model",
              basicAuth: { username: "user", password: "secret" },
            },
          },
        ],
        results: [{ cpId: "cp-new" }],
      },
      {
        name: "updateChargePoint",
        invoke: (service) =>
          service.updateChargePoint({
            cpId: "cp-1",
            wsUrl: "ws://example.test/updated",
            connectors: 2,
            vendor: "Vendor",
            model: "Model",
            basicAuth: { username: "user" },
          }),
        expected: [
          {
            method: "cp.update",
            params: {
              cpId: "cp-1",
              wsUrl: "ws://example.test/updated",
              connectors: 2,
              vendor: "Vendor",
              model: "Model",
              basicAuth: { username: "user" },
            },
          },
        ],
        results: [{ cpId: "cp-1" }],
      },
      {
        name: "setChargePointLabels",
        invoke: (service) =>
          service.setChargePointLabels("cp-1", { site: "s1", env: "" }),
        expected: [
          {
            method: "cp.labels.set",
            params: { cpId: "cp-1", labels: { site: "s1", env: "" } },
          },
        ],
        results: [{ cpId: "cp-1" }],
      },
      {
        name: "listFleetTemplates",
        invoke: (service) => service.listFleetTemplates(),
        expected: [{ method: "fleet.template.list", params: {} }],
        results: [[]],
      },
      {
        name: "getFleetTemplate",
        invoke: (service) => service.getFleetTemplate("t"),
        expected: [{ method: "fleet.template.get", params: { id: "t" } }],
        results: [
          {
            id: "t",
            name: "T",
            groups: [
              { name: "g", members: [{ cpId: "A", blueprintId: "ac-22kw" }] },
            ],
          },
        ],
      },
      {
        name: "saveFleetTemplate",
        invoke: (service) =>
          service.saveFleetTemplate({
            id: "t",
            name: "T",
            groups: [
              { name: "g", members: [{ cpId: "A", blueprintId: "ac-22kw" }] },
            ],
          }),
        expected: [
          {
            method: "fleet.template.save",
            params: {
              template: {
                id: "t",
                name: "T",
                groups: [
                  {
                    name: "g",
                    members: [{ cpId: "A", blueprintId: "ac-22kw" }],
                  },
                ],
              },
            },
          },
        ],
        results: [{ id: "t" }],
      },
      {
        name: "deleteFleetTemplate",
        invoke: (service) => service.deleteFleetTemplate("t"),
        expected: [{ method: "fleet.template.delete", params: { id: "t" } }],
        results: [{ ok: true }],
      },
      {
        name: "createFleet",
        invoke: (service) =>
          service.createFleet({ templateId: "t", idPrefix: "x-" }),
        expected: [
          {
            method: "fleet.create",
            params: { templateId: "t", idPrefix: "x-" },
          },
        ],
        results: [{ templateId: "t", created: ["x-A"], failed: [] }],
      },
      {
        name: "removeChargePoint",
        invoke: (service) => service.removeChargePoint("cp-1"),
        expected: [{ method: "cp.delete", params: { cpId: "cp-1" } }],
        results: [{ ok: true }],
      },
      {
        name: "ping",
        invoke: (service) => service.ping(),
        expected: [{ method: "cp.list", params: {} }],
        results: [[]],
      },
      {
        name: "resetAllState",
        invoke: (service) => service.resetAllState(),
        expected: [{ method: "state.reset", params: {} }],
        results: [{ ok: true }],
      },
      {
        name: "clearStoredLogs",
        invoke: (service) => service.clearStoredLogs("cp-1"),
        expected: [{ method: "logs.clear", params: { cpId: "cp-1" } }],
        results: [{ ok: true }],
      },
      {
        name: "listStoredLogs",
        invoke: (service) => service.listStoredLogs("cp-1"),
        expected: [{ method: "logs.get", params: { cpId: "cp-1" } }],
        results: [[]],
      },
      {
        name: "listScenarioRuns",
        invoke: (service) =>
          service.listScenarioRuns({
            cpId: "cp-1",
            connectorId: 1,
            scenarioId: "s1",
            verdict: "FAIL",
            limit: 10,
            offset: 20,
          }),
        expected: [
          {
            method: "scenario.runs.list",
            params: {
              cpId: "cp-1",
              connectorId: 1,
              scenarioId: "s1",
              verdict: "FAIL",
              limit: 10,
              offset: 20,
            },
          },
        ],
        results: [{ runs: [], total: 0 }],
      },
      {
        name: "getOperationalTimeline",
        invoke: (service) =>
          service.getOperationalTimeline("cp-1", {
            connectorId: 1,
            kinds: ["connected"],
            limit: 5,
            order: "desc",
          }),
        expected: [
          {
            method: "timeline.get",
            params: {
              cpId: "cp-1",
              connectorId: 1,
              kinds: ["connected"],
              limit: 5,
              order: "desc",
            },
          },
        ],
        results: [{ version: "1.0", entries: [], total: 0 }],
      },
      {
        name: "listChargingSessions",
        invoke: (service) =>
          service.listChargingSessions("cp-1", {
            connectorId: 2,
            outcomes: ["active", "failed"],
            limit: 5,
            order: "asc",
          }),
        expected: [
          {
            method: "sessions.list",
            params: {
              cpId: "cp-1",
              connectorId: 2,
              outcomes: ["active", "failed"],
              limit: 5,
              order: "asc",
            },
          },
        ],
        results: [{ sessions: [], total: 0 }],
      },
      {
        name: "getConfigurationKeys",
        invoke: (service) =>
          service.getConfigurationKeys("cp-1", ["HeartbeatInterval"]),
        expected: [
          {
            method: "cp.config_keys.get",
            params: { cpId: "cp-1", keys: ["HeartbeatInterval"] },
          },
        ],
        results: [{ keys: [], unknown: [] }],
      },
      {
        name: "setConfigurationKey",
        invoke: (service) =>
          service.setConfigurationKey("cp-1", "HeartbeatInterval", "30"),
        expected: [
          {
            method: "cp.config_keys.set",
            params: { cpId: "cp-1", key: "HeartbeatInterval", value: "30" },
          },
        ],
        results: [{ key: "HeartbeatInterval", status: "Accepted" }],
      },
      {
        name: "loadConfig",
        invoke: (service) => service.loadConfig(),
        expected: [{ method: "config.get", params: {} }],
        results: [null],
      },
      {
        name: "saveConfig",
        invoke: (service) =>
          service.saveConfig({
            wsURL: "ws://example.test/ocpp",
            ChargePointID: "cp-1",
            connectorNumber: 1,
            tagID: "TAG-1",
            ocppVersion: "OCPP-1.6J",
            basicAuthSettings: {
              enabled: true,
              username: "user",
              password: "secret",
            },
            autoMeterValueSetting: {
              enabled: false,
              interval: 30,
              value: 10,
            },
            Experimental: null,
            BootNotification: null,
          }),
        expected: [
          {
            method: "config.save",
            params: {
              config: {
                wsURL: "ws://example.test/ocpp",
                ChargePointID: "cp-1",
                connectorNumber: 1,
                tagID: "TAG-1",
                ocppVersion: "OCPP-1.6J",
                basicAuthSettings: {
                  enabled: true,
                  username: "user",
                  password: "secret",
                },
                autoMeterValueSetting: {
                  enabled: false,
                  interval: 30,
                  value: 10,
                },
                Experimental: null,
                BootNotification: null,
              },
            },
          },
        ],
        results: [{ ok: true }],
      },
      {
        name: "subscribeConfig",
        invoke: (service) => service.subscribeConfig(() => undefined),
        expected: [
          {
            method: "events.subscribe",
            params: { scope: "config", snapshot: "scope" },
          },
          { method: "config.get", params: {} },
        ],
        results: [subscribeResult("config"), null],
      },
      {
        name: "connect",
        invoke: (service) => service.connect("cp-1"),
        expected: [{ cpId: "cp-1", method: "connect", params: {} }],
        results: [undefined],
      },
      {
        name: "disconnect",
        invoke: (service) => service.disconnect("cp-1"),
        expected: [{ cpId: "cp-1", method: "disconnect", params: {} }],
        results: [undefined],
      },
      {
        name: "reset",
        invoke: (service) => service.reset("cp-1"),
        expected: [{ cpId: "cp-1", method: "reset", params: {} }],
        results: [undefined],
      },
      {
        name: "sendHeartbeat",
        invoke: (service) => service.sendHeartbeat("cp-1"),
        expected: [{ cpId: "cp-1", method: "heartbeat", params: {} }],
        results: [undefined],
      },
      {
        name: "startHeartbeat",
        invoke: (service) => service.startHeartbeat("cp-1", 30),
        expected: [
          {
            cpId: "cp-1",
            method: "start_heartbeat",
            params: { interval: 30 },
          },
        ],
        results: [undefined],
      },
      {
        name: "stopHeartbeat",
        invoke: (service) => service.stopHeartbeat("cp-1"),
        expected: [{ cpId: "cp-1", method: "stop_heartbeat", params: {} }],
        results: [undefined],
      },
      {
        name: "authorize",
        invoke: (service) => service.authorize("cp-1", "TAG-1"),
        expected: [
          {
            cpId: "cp-1",
            method: "authorize",
            params: { tagId: "TAG-1" },
          },
        ],
        results: [undefined],
      },
      {
        name: "sendOcppCall",
        invoke: (service) =>
          service.sendOcppCall("cp-1", {
            action: "Heartbeat",
            payload: {},
            skipValidation: true,
          }),
        expected: [
          {
            cpId: "cp-1",
            method: "send_ocpp_call",
            params: { action: "Heartbeat", payload: {}, skipValidation: true },
          },
        ],
        results: [
          {
            kind: "callResult",
            messageId: "m1",
            sentFrame: '[2,"m1","Heartbeat",{}]',
            payload: {},
          },
        ],
      },
      {
        name: "sendRawFrame",
        invoke: (service) =>
          service.sendRawFrame("cp-1", { frame: '[2,"r1"]', waitMs: 100 }),
        expected: [
          {
            cpId: "cp-1",
            method: "send_raw_frame",
            params: { frame: '[2,"r1"]', waitMs: 100 },
          },
        ],
        results: [
          { sentFrame: '[2,"r1"]', messageId: "r1", reply: null, closed: null },
        ],
      },
      {
        name: "get15118EVCertificate",
        invoke: (service) =>
          service.get15118EVCertificate("cp-1", {
            iso15118SchemaVersion: "urn:iso:15118:2:2013:MsgDef",
            action: "Install",
            exiRequest: "AAAA",
          }),
        expected: [
          {
            cpId: "cp-1",
            method: "get_15118_ev_certificate",
            params: {
              iso15118SchemaVersion: "urn:iso:15118:2:2013:MsgDef",
              action: "Install",
              exiRequest: "AAAA",
            },
          },
        ],
        results: [{ responses: [{ status: "Accepted", exiResponse: "BBBB" }] }],
      },
      {
        name: "startTransaction",
        invoke: (service) => service.startTransaction("cp-1", 1, "TAG-1"),
        expected: [
          {
            cpId: "cp-1",
            method: "start_transaction",
            params: { connector: 1, tagId: "TAG-1" },
          },
        ],
        results: [undefined],
      },
      {
        name: "stopTransaction",
        invoke: (service) => service.stopTransaction("cp-1", 1),
        expected: [
          {
            cpId: "cp-1",
            method: "stop_transaction",
            params: { connector: 1 },
          },
        ],
        results: [undefined],
      },
      {
        name: "sendStatusNotification",
        invoke: (service) =>
          service.sendStatusNotification("cp-1", 0, OCPPStatus.Available),
        expected: [
          {
            cpId: "cp-1",
            method: "update_connector_status",
            params: { connector: 0, status: "Available" },
          },
        ],
        results: [undefined],
      },
      {
        name: "sendDiagnosticsStatusNotification",
        invoke: (service) =>
          service.sendDiagnosticsStatusNotification("cp-1", "Uploading"),
        expected: [
          {
            cpId: "cp-1",
            method: "diagnostics_status_notification",
            params: { status: "Uploading" },
          },
        ],
        results: [undefined],
      },
      {
        name: "sendFirmwareStatusNotification",
        invoke: (service) =>
          service.sendFirmwareStatusNotification("cp-1", "Downloaded"),
        expected: [
          {
            cpId: "cp-1",
            method: "firmware_status_notification",
            params: { status: "Downloaded" },
          },
        ],
        results: [undefined],
      },
      {
        name: "sendSecurityEventNotification",
        invoke: (service) =>
          service.sendSecurityEventNotification(
            "cp-1",
            "SettingSystemTime",
            "clock adjusted",
          ),
        expected: [
          {
            cpId: "cp-1",
            method: "security_event_notification",
            params: { type: "SettingSystemTime", techInfo: "clock adjusted" },
          },
        ],
        results: [undefined],
      },
      {
        name: "sendSignCertificate",
        invoke: (service) => service.sendSignCertificate("cp-1", "CSR"),
        expected: [
          {
            cpId: "cp-1",
            method: "sign_certificate",
            params: { csr: "CSR" },
          },
        ],
        results: [undefined],
      },
      {
        name: "evDisconnected",
        invoke: (service) => service.evDisconnected("cp-1", 1),
        expected: [
          {
            cpId: "cp-1",
            method: "ev_disconnected",
            params: { connector: 1 },
          },
        ],
        results: [undefined],
      },
      {
        name: "setMeterValue",
        invoke: (service) => service.setMeterValue("cp-1", 1, 1200),
        expected: [
          {
            cpId: "cp-1",
            method: "set_meter_value",
            params: { connector: 1, value: 1200 },
          },
        ],
        results: [undefined],
      },
      {
        name: "sendMeterValue",
        invoke: (service) => service.sendMeterValue("cp-1", 1),
        expected: [
          {
            cpId: "cp-1",
            method: "send_meter_value",
            params: { connector: 1 },
          },
        ],
        results: [undefined],
      },
      {
        name: "removeConnector",
        invoke: (service) => service.removeConnector("cp-1", 1),
        expected: [
          {
            cpId: "cp-1",
            method: "remove_connector",
            params: { connector: 1 },
          },
        ],
        results: [{ removed: true }],
      },
      {
        name: "setEVSettings",
        invoke: (service) => service.setEVSettings("cp-1", 1, ev),
        expected: [
          {
            cpId: "cp-1",
            method: "set_ev_settings",
            params: { connector: 1, settings: ev },
          },
        ],
        results: [undefined],
      },
      {
        name: "getEVSettings",
        invoke: (service) => service.getEVSettings("cp-1", 1),
        expected: [{ cpId: "cp-1", method: "status", params: {} }],
        results: [statusWithConnector],
      },
      {
        name: "applyDefaultEVSettings",
        invoke: (service) => service.applyDefaultEVSettings(ev),
        expected: [
          {
            method: "ev_settings.apply_default",
            params: { settings: ev },
          },
        ],
        results: [undefined],
      },
      {
        name: "setAutoMeterValueConfig",
        invoke: (service) =>
          service.setAutoMeterValueConfig("cp-1", 1, autoMeter),
        expected: [
          {
            cpId: "cp-1",
            method: "set_auto_meter_config",
            params: { connector: 1, config: autoMeter },
          },
        ],
        results: [undefined],
      },
      {
        name: "getAutoMeterValueConfig",
        invoke: (service) => service.getAutoMeterValueConfig("cp-1", 1),
        expected: [{ cpId: "cp-1", method: "status", params: {} }],
        results: [statusWithConnector],
      },
      {
        name: "getAutoMeterConfig",
        invoke: (service) => service.getAutoMeterConfig("cp-1", 1),
        expected: [
          {
            method: "connector_settings.auto_meter.get",
            params: { cpId: "cp-1", connectorId: 1 },
          },
        ],
        results: [autoMeter],
      },
      {
        name: "saveAutoMeterConfig",
        invoke: (service) => service.saveAutoMeterConfig("cp-1", 1, autoMeter),
        expected: [
          {
            method: "connector_settings.auto_meter.save",
            params: { cpId: "cp-1", connectorId: 1, config: autoMeter },
          },
        ],
        results: [{ ok: true }],
      },
      {
        name: "setAutoResetToAvailable",
        invoke: (service) => service.setAutoResetToAvailable("cp-1", 1, false),
        expected: [
          {
            cpId: "cp-1",
            method: "set_auto_reset_to_available",
            params: { connector: 1, enabled: false },
          },
        ],
        results: [undefined],
      },
      {
        name: "setConnectorMode",
        invoke: (service) => service.setConnectorMode("cp-1", 1, "scenario"),
        expected: [
          {
            cpId: "cp-1",
            method: "set_mode",
            params: { connector: 1, mode: "scenario" },
          },
        ],
        results: [undefined],
      },
      {
        name: "setConnectorSoc",
        invoke: (service) => service.setConnectorSoc("cp-1", 1, 42),
        expected: [
          {
            cpId: "cp-1",
            method: "set_soc",
            params: { connector: 1, soc: 42 },
          },
        ],
        results: [undefined],
      },
      {
        name: "setConnectorSocMeterSync",
        invoke: (service) => service.setConnectorSocMeterSync("cp-1", 1, true),
        expected: [
          {
            cpId: "cp-1",
            method: "set_soc_meter_sync",
            params: { connector: 1, enabled: true },
          },
        ],
        results: [undefined],
      },
      {
        name: "getSocMeterSync",
        invoke: (service) => service.getSocMeterSync("cp-1", 1),
        expected: [
          {
            method: "connector_settings.soc_meter_sync.get",
            params: { cpId: "cp-1", connectorId: 1 },
          },
        ],
        results: [true],
      },
      {
        name: "saveSocMeterSync",
        invoke: (service) => service.saveSocMeterSync("cp-1", 1, true),
        expected: [
          {
            method: "connector_settings.soc_meter_sync.save",
            params: { cpId: "cp-1", connectorId: 1, enabled: true },
          },
        ],
        results: [{ ok: true }],
      },
      {
        name: "getChargingProfiles",
        invoke: (service) => service.getChargingProfiles("cp-1", 1),
        expected: [
          {
            cpId: "cp-1",
            method: "get_charging_profiles",
            params: { connector: 1 },
          },
        ],
        results: [[{ id: 99 }]],
      },
      {
        name: "getStateHistory",
        invoke: (service) => service.getStateHistory("cp-1", { limit: 10 }),
        expected: [
          {
            cpId: "cp-1",
            method: "get_state_history",
            params: { options: { limit: 10 } },
          },
        ],
        results: [[]],
      },
      {
        name: "listScenarioDefinitions",
        invoke: (service) => service.listScenarioDefinitions("cp-1", null),
        expected: [
          {
            method: "scenario.definitions.list",
            params: { cpId: "cp-1", connectorId: null },
          },
        ],
        results: [[]],
      },
      {
        name: "saveScenarioDefinition",
        invoke: (service) =>
          service.saveScenarioDefinition("cp-1", 1, definition),
        expected: [
          {
            method: "scenario.definitions.save",
            params: { cpId: "cp-1", connectorId: 1, definition },
          },
        ],
        results: [definition],
      },
      {
        name: "replaceConnectorScenarioDefinitions",
        invoke: (service) =>
          service.replaceConnectorScenarioDefinitions("cp-1", 1, [
            definition,
            definitionTwo,
          ]),
        expected: [
          {
            method: "scenario.definitions.replace",
            params: {
              cpId: "cp-1",
              connectorId: 1,
              definitions: [definition, definitionTwo],
            },
          },
        ],
        results: [[definition, definitionTwo]],
      },
      {
        name: "deleteScenarioDefinition",
        invoke: (service) =>
          service.deleteScenarioDefinition("cp-1", 1, definition.id),
        expected: [
          {
            method: "scenario.definitions.delete",
            params: {
              cpId: "cp-1",
              connectorId: 1,
              definitionId: definition.id,
            },
          },
        ],
        results: [{ ok: true }],
      },
      {
        name: "subscribeScenarioDefinitions",
        invoke: (service) =>
          service.subscribeScenarioDefinitions("cp-1", 1, () => undefined),
        expected: [
          {
            method: "events.subscribe",
            params: { scope: "scenario-definitions", snapshot: "scope" },
          },
          {
            method: "scenario.definitions.list",
            params: { cpId: "cp-1", connectorId: 1 },
          },
        ],
        results: [subscribeResult("scenario-definitions"), []],
      },
      {
        name: "getScenarioTemplates",
        invoke: (service) => service.getScenarioTemplates(),
        expected: [{ method: "scenario.templates", params: {} }],
        results: [[]],
      },
      {
        name: "loadScenarioTemplate",
        invoke: (service) =>
          service.loadScenarioTemplate("cp-1", "template-1", 1, {
            maxChargingPowerKw: 3,
          }),
        expected: [
          {
            cpId: "cp-1",
            method: "load_scenario_template",
            params: {
              connector: 1,
              templateId: "template-1",
              evSettings: { maxChargingPowerKw: 3 },
            },
          },
        ],
        results: [{ scenarioId: "template-scenario" }],
      },
      {
        name: "loadScenario",
        invoke: (service) => service.loadScenario("cp-1", 1, definition),
        expected: [
          {
            cpId: "cp-1",
            method: "load_scenario",
            params: { connector: 1, scenario: definition },
          },
        ],
        results: [{ scenarioId: "loaded-scenario" }],
      },
      {
        name: "listScenarios",
        invoke: (service) => service.listScenarios("cp-1", 1),
        expected: [
          {
            cpId: "cp-1",
            method: "list_scenarios",
            params: { connector: 1 },
          },
        ],
        results: [[]],
      },
      {
        name: "runScenario",
        invoke: (service) => service.runScenario("cp-1", 1, "scenario-1"),
        expected: [
          {
            cpId: "cp-1",
            method: "run_scenario",
            params: { connector: 1, scenarioId: "scenario-1" },
          },
        ],
        results: [undefined],
      },
      {
        name: "runScenarioFile",
        invoke: (service) =>
          service.runScenarioFile("cp-1", "/tmp/scenario.json", {
            connectorId: 1,
          }),
        expected: [
          {
            cpId: "cp-1",
            method: "run_scenario_file",
            params: { connector: 1, file: "/tmp/scenario.json" },
          },
        ],
        results: [{ scenarioId: "file-scenario" }],
      },
      {
        name: "runScenarioTemplate",
        invoke: (service) =>
          service.runScenarioTemplate("cp-1", "template-1", {
            connectorId: 1,
            evSettings: { maxChargingPowerKw: 3 },
          }),
        expected: [
          {
            cpId: "cp-1",
            method: "run_scenario_template",
            params: {
              connector: 1,
              templateId: "template-1",
              evSettings: { maxChargingPowerKw: 3 },
            },
          },
        ],
        results: [{ scenarioId: "template-scenario" }],
      },
      {
        name: "stopScenario",
        invoke: (service) => service.stopScenario("cp-1", 1, "scenario-1"),
        expected: [
          {
            cpId: "cp-1",
            method: "stop_scenario",
            params: { connector: 1, scenarioId: "scenario-1" },
          },
        ],
        results: [undefined],
      },
      {
        name: "stepScenario",
        invoke: (service) => service.stepScenario("cp-1", 1, "scenario-1"),
        expected: [
          {
            cpId: "cp-1",
            method: "step_scenario",
            params: { connector: 1, scenarioId: "scenario-1", force: false },
          },
        ],
        results: [undefined],
      },
      {
        name: "extendScenarioWait",
        invoke: (service) =>
          service.extendScenarioWait("cp-1", 1, "scenario-1", 30),
        expected: [
          {
            cpId: "cp-1",
            method: "extend_scenario_wait",
            params: { connector: 1, scenarioId: "scenario-1", seconds: 30 },
          },
        ],
        results: [undefined],
      },
      {
        name: "retryScenarioWait",
        invoke: (service) => service.retryScenarioWait("cp-1", 1, "scenario-1"),
        expected: [
          {
            cpId: "cp-1",
            method: "retry_scenario_wait",
            params: { connector: 1, scenarioId: "scenario-1" },
          },
        ],
        results: [undefined],
      },
      {
        name: "continueScenarioWait",
        invoke: (service) =>
          service.continueScenarioWait("cp-1", 1, "scenario-1"),
        expected: [
          {
            cpId: "cp-1",
            method: "continue_scenario_wait",
            params: { connector: 1, scenarioId: "scenario-1" },
          },
        ],
        results: [undefined],
      },
      {
        name: "stopAllScenarios",
        invoke: (service) => service.stopAllScenarios("cp-1", 1),
        expected: [
          {
            cpId: "cp-1",
            method: "stop_all_scenarios",
            params: { connector: 1 },
          },
        ],
        results: [undefined],
      },
      {
        name: "removeScenario",
        invoke: (service) => service.removeScenario("cp-1", 1, "scenario-1"),
        expected: [
          {
            cpId: "cp-1",
            method: "remove_scenario",
            params: { connector: 1, scenarioId: "scenario-1" },
          },
        ],
        results: [{ removed: true }],
      },
      {
        name: "getScenarioStatus",
        invoke: (service) => service.getScenarioStatus("cp-1", 1, "scenario-1"),
        expected: [
          {
            cpId: "cp-1",
            method: "scenario_status",
            params: { connector: 1, scenarioId: "scenario-1" },
          },
        ],
        results: [null],
      },
      {
        name: "getScenario",
        invoke: (service) => service.getScenario("cp-1", 1, "scenario-1"),
        expected: [
          {
            cpId: "cp-1",
            method: "get_scenario",
            params: { connector: 1, scenarioId: "scenario-1" },
          },
        ],
        results: [definition],
      },
      {
        name: "subscribe",
        invoke: (service) => service.subscribe("cp-1", () => undefined),
        expected: [
          {
            method: "events.subscribe",
            params: { scope: "cp-1", snapshot: "scope" },
          },
        ],
        results: [subscribeResult("cp-1")],
      },
      {
        name: "subscribeRegistry",
        invoke: (service) => service.subscribeRegistry(() => undefined),
        expected: [
          {
            method: "events.subscribe",
            params: { scope: "registry", snapshot: "scope" },
          },
        ],
        results: [subscribeResult("registry")],
      },
    ];

    for (const testCase of cases) {
      socketMockState.sockets.splice(0);
      socketMockState.io.mockClear();
      const service = new RemoteChargePointService("http://127.0.0.1:9700");
      const returned = testCase.invoke(service);

      for (const [index, expected] of testCase.expected.entries()) {
        const ack = latestSocket().acks.shift();
        if (!ack) {
          throw new Error(
            `missing pending ack for ${testCase.name} -> ${expected.method}`,
          );
        }
        expect(ack.event, testCase.name).toBe("rpc");
        expect(ack.request, testCase.name).toEqual(expected);
        ack.resolve({ ok: true, result: testCase.results[index] });
        await flush();
        await flush();
      }

      if (isPromiseLike(returned)) await returned;
      service.dispose();
    }
  });
});
