/* eslint-disable @typescript-eslint/no-explicit-any */
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ScenarioDefinition } from "@ocpp-cp-simulator/core/cp/application/scenario/ScenarioTypes";
import { type WireSimulatorConfig } from "@ocpp-cp-simulator/contracts/index";

vi.mock("socket.io-client", async () => {
  const { socketMockState } = await import("./__tests__/socketTestKit");
  return { io: socketMockState.io };
});

import { RemoteChargePointService } from "./RemoteChargePointService";
import {
  resetSocketMock,
  evSettings,
  flush,
  latestSocket,
  nextAck,
  scenarioDefinition,
  scenarioDefinitionsPayload,
  subscribeResult,
  wireSimulatorConfig,
} from "./__tests__/socketTestKit";

beforeEach(resetSocketMock);

describe("RemoteChargePointService socket.io rpc", () => {
  it("sends scenario file/template run RPC payloads", async () => {
    const service = new RemoteChargePointService("http://127.0.0.1:9700");

    const fileRun = service.runScenarioFile("cp-1", "/tmp/flow.json", {
      connectorId: 2,
    });
    const fileAck = nextAck();
    expect(fileAck.request).toEqual({
      cpId: "cp-1",
      method: "run_scenario_file",
      params: { connector: 2, file: "/tmp/flow.json" },
    });
    fileAck.resolve({ ok: true, result: { scenarioId: "file-scenario" } });
    await expect(fileRun).resolves.toEqual({ scenarioId: "file-scenario" });

    const templateRun = service.runScenarioTemplate(
      "cp-1",
      "essential-cp-behavior",
      { connectorId: 3, evSettings: { maxChargingPowerKw: 3 } },
    );
    const templateAck = nextAck();
    expect(templateAck.request).toEqual({
      cpId: "cp-1",
      method: "run_scenario_template",
      params: {
        connector: 3,
        templateId: "essential-cp-behavior",
        evSettings: { maxChargingPowerKw: 3 },
      },
    });
    templateAck.resolve({
      ok: true,
      result: { scenarioId: "template-scenario" },
    });
    await expect(templateRun).resolves.toEqual({
      scenarioId: "template-scenario",
    });
  });

  it("requests scenario templates through a cp-less rpc", async () => {
    const service = new RemoteChargePointService("http://127.0.0.1:9700");
    const promise = service.getScenarioTemplates();
    const ack = nextAck();
    const templates = [
      {
        id: "essential-cp-behavior",
        name: "Essential CP Behavior",
        description: "demo template",
      },
    ];

    expect(ack.request).toEqual({
      method: "scenario.templates",
      params: {},
    });

    ack.resolve({ ok: true, result: templates });
    await expect(promise).resolves.toEqual(templates);
  });

  it("loads redacted config through config.get rpc", async () => {
    const service = new RemoteChargePointService("http://127.0.0.1:9700");
    const promise = service.loadConfig();
    const ack = nextAck();
    const config = {
      wsURL: "ws://example.test/ocpp",
      ChargePointID: "cp-1",
      connectorNumber: 1,
      tagID: "TAG-1",
      ocppVersion: "OCPP-1.6J",
      basicAuthSettings: {
        enabled: true,
        username: "user",
      },
      autoMeterValueSetting: {
        enabled: false,
        interval: 30,
        value: 10,
      },
      Experimental: null,
      BootNotification: {
        chargePointVendor: "Vendor",
        chargePointModel: "Model",
      },
    };

    expect(ack.request).toEqual({
      method: "config.get",
      params: {},
    });

    ack.resolve({ ok: true, result: config });
    await expect(promise).resolves.toEqual(config);
    expect("password" in config.basicAuthSettings).toBe(false);
  });

  it("subscribeConfig delivers live redacted updates and stops after unsubscribe", async () => {
    const service = new RemoteChargePointService("http://127.0.0.1:9700");
    const configs: Array<WireSimulatorConfig | null> = [];

    const unsubscribe = service.subscribeConfig((config) => {
      configs.push(config);
    });

    const subscribeAck = nextAck();
    expect(subscribeAck.request).toEqual({
      method: "events.subscribe",
      params: { scope: "config" },
    });
    subscribeAck.resolve({ ok: true, result: subscribeResult("config") });
    await flush();
    await flush();

    const initial = wireSimulatorConfig("cp-initial");
    const getAck = nextAck();
    expect(getAck.request).toEqual({
      method: "config.get",
      params: {},
    });
    getAck.resolve({ ok: true, result: initial });
    await flush();
    await flush();

    expect(configs).toEqual([initial]);

    const changed = wireSimulatorConfig("cp-changed", "changed-user");
    latestSocket().serverEvent({
      kind: "config",
      event: "config-changed",
      config: changed,
    });

    expect(configs).toEqual([initial, changed]);
    expect(configs[1]?.basicAuthSettings).toEqual({
      enabled: true,
      username: "changed-user",
    });
    expect("password" in (configs[1]?.basicAuthSettings ?? {})).toBe(false);
    expect(JSON.stringify(configs[1])).not.toContain("secret");

    unsubscribe();
    const unsubscribeAck = nextAck();
    expect(unsubscribeAck.request).toEqual({
      method: "events.unsubscribe",
      params: { scope: "config" },
    });
    unsubscribeAck.resolve({ ok: true, result: { ok: true } });

    latestSocket().serverEvent({
      kind: "config",
      event: "config-changed",
      config: wireSimulatorConfig("cp-ignored"),
    });

    expect(configs).toEqual([initial, changed]);
  });

  it("sends scenario definition persistence rpc payloads", async () => {
    const service = new RemoteChargePointService("http://127.0.0.1:9700");
    const first = scenarioDefinition("first");
    const second = scenarioDefinition("second");

    const listPromise = service.listScenarioDefinitions("cp-1", null);
    const listAck = nextAck();
    expect(listAck.request).toEqual({
      method: "scenario.definitions.list",
      params: { cpId: "cp-1", connectorId: null },
    });
    listAck.resolve({ ok: true, result: [first] });
    await expect(listPromise).resolves.toEqual([first]);

    const savePromise = service.saveScenarioDefinition("cp-1", 1, first);
    const saveAck = nextAck();
    expect(saveAck.request).toEqual({
      method: "scenario.definitions.save",
      params: { cpId: "cp-1", connectorId: 1, definition: first },
    });
    saveAck.resolve({ ok: true, result: first });
    await expect(savePromise).resolves.toEqual(first);

    const replacePromise = service.replaceConnectorScenarioDefinitions(
      "cp-1",
      1,
      [first, second],
    );
    const replaceAck = nextAck();
    expect(replaceAck.request).toEqual({
      method: "scenario.definitions.replace",
      params: {
        cpId: "cp-1",
        connectorId: 1,
        definitions: [first, second],
      },
    });
    replaceAck.resolve({ ok: true, result: [first, second] });
    await expect(replacePromise).resolves.toEqual([first, second]);

    const deletePromise = service.deleteScenarioDefinition("cp-1", 1, "first");
    const deleteAck = nextAck();
    expect(deleteAck.request).toEqual({
      method: "scenario.definitions.delete",
      params: { cpId: "cp-1", connectorId: 1, definitionId: "first" },
    });
    deleteAck.resolve({ ok: true, result: { ok: true } });
    await expect(deletePromise).resolves.toBeUndefined();
  });

  it("subscribeScenarioDefinitions delivers filtered live updates and stops after unsubscribe", async () => {
    const service = new RemoteChargePointService("http://127.0.0.1:9700");
    const initial = scenarioDefinition("initial");
    const changed = scenarioDefinition("changed");
    const ignored = scenarioDefinition("ignored");
    const updates: ScenarioDefinition[][] = [];

    const unsubscribe = service.subscribeScenarioDefinitions(
      "cp-1",
      1,
      (definitions) => {
        updates.push(definitions);
      },
    );

    const subscribeAck = nextAck();
    expect(subscribeAck.request).toEqual({
      method: "events.subscribe",
      params: { scope: "scenario-definitions" },
    });
    subscribeAck.resolve({
      ok: true,
      result: subscribeResult("scenario-definitions"),
    });
    await flush();
    await flush();

    const listAck = nextAck();
    expect(listAck.request).toEqual({
      method: "scenario.definitions.list",
      params: { cpId: "cp-1", connectorId: 1 },
    });
    listAck.resolve({ ok: true, result: [initial] });
    await flush();
    await flush();

    expect(updates).toEqual([[initial]]);

    latestSocket().serverEvent({
      kind: "scenario-definitions",
      event: "scenario-definitions-changed",
      cpId: "cp-2",
      connectorId: 1,
      definitions: scenarioDefinitionsPayload(ignored),
    });
    latestSocket().serverEvent({
      kind: "scenario-definitions",
      event: "scenario-definitions-changed",
      cpId: "cp-1",
      connectorId: 2,
      definitions: scenarioDefinitionsPayload(ignored),
    });

    expect(updates).toEqual([[initial]]);

    latestSocket().serverEvent({
      kind: "scenario-definitions",
      event: "scenario-definitions-changed",
      cpId: "cp-1",
      connectorId: 1,
      definitions: scenarioDefinitionsPayload(changed),
    });

    expect(updates).toEqual([[initial], [changed]]);

    unsubscribe();
    const unsubscribeAck = nextAck();
    expect(unsubscribeAck.request).toEqual({
      method: "events.unsubscribe",
      params: { scope: "scenario-definitions" },
    });
    unsubscribeAck.resolve({ ok: true, result: { ok: true } });

    latestSocket().serverEvent({
      kind: "scenario-definitions",
      event: "scenario-definitions-changed",
      cpId: "cp-1",
      connectorId: 1,
      definitions: scenarioDefinitionsPayload(ignored),
    });

    expect(updates).toEqual([[initial], [changed]]);
  });
});
