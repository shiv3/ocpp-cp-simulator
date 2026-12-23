import { describe, expect, it, vi } from "vitest";
import {
  RemoteConnectorRpc,
  type RemoteConnectorRpcHost,
} from "./RemoteConnectorRpc";

function setup(
  over: {
    rpc?: (...a: unknown[]) => unknown;
    runCpRpc?: (...a: unknown[]) => unknown;
    snapshot?: unknown;
  } = {},
) {
  const rpc = vi.fn(async (...a: unknown[]) => over.rpc?.(...a));
  const runCpRpc = vi.fn(async (...a: unknown[]) => over.runCpRpc?.(...a));
  const setBounded = vi.fn(
    (map: Map<unknown, unknown>, k: unknown, v: unknown) => {
      map.set(k, v);
    },
  );
  const host = {
    rpc,
    runCpRpc,
    getChargePoint: vi.fn(async () => over.snapshot ?? null),
    setBounded,
    activeStateHistory: new Map(),
  } as unknown as RemoteConnectorRpcHost;
  return { api: new RemoteConnectorRpc(host), host, rpc, runCpRpc, setBounded };
}

describe("per-charge-point commands go through runCpRpc with the connector", () => {
  const cfg = { a: 1 } as never;
  it.each([
    [
      "removeConnector",
      (a: RemoteConnectorRpc) => a.removeConnector("CP", 2),
      "remove_connector",
      { connector: 2 },
    ],
    [
      "setEVSettings",
      (a: RemoteConnectorRpc) => a.setEVSettings("CP", 2, cfg),
      "set_ev_settings",
      { connector: 2, settings: { a: 1 } },
    ],
    [
      "setAutoMeterValueConfig",
      (a: RemoteConnectorRpc) => a.setAutoMeterValueConfig("CP", 2, cfg),
      "set_auto_meter_config",
      { connector: 2, config: { a: 1 } },
    ],
    [
      "setAutoTrafficConfig",
      (a: RemoteConnectorRpc) => a.setAutoTrafficConfig("CP", 2, cfg),
      "set_auto_traffic_config",
      { connector: 2, config: { a: 1 } },
    ],
    [
      "setAutoResetToAvailable",
      (a: RemoteConnectorRpc) => a.setAutoResetToAvailable("CP", 2, false),
      "set_auto_reset_to_available",
      { connector: 2, enabled: false },
    ],
    [
      "setConnectorMode",
      (a: RemoteConnectorRpc) => a.setConnectorMode("CP", 2, "scenario"),
      "set_mode",
      { connector: 2, mode: "scenario" },
    ],
    [
      "setConnectorSoc",
      (a: RemoteConnectorRpc) => a.setConnectorSoc("CP", 2, 40),
      "set_soc",
      { connector: 2, soc: 40 },
    ],
    [
      "setConnectorSoc null",
      (a: RemoteConnectorRpc) => a.setConnectorSoc("CP", 2, null),
      "set_soc",
      { connector: 2, soc: null },
    ],
    [
      "setConnectorSocMeterSync",
      (a: RemoteConnectorRpc) => a.setConnectorSocMeterSync("CP", 2, true),
      "set_soc_meter_sync",
      { connector: 2, enabled: true },
    ],
  ])("%s", async (_name, call, method, params) => {
    const { api, runCpRpc, rpc } = setup();
    await call(api);
    expect(runCpRpc).toHaveBeenCalledWith("CP", method, params);
    expect(rpc).not.toHaveBeenCalled();
  });
});

describe("stored connector settings go through rpc with cpId and connectorId", () => {
  const cfg = { a: 1 } as never;
  it.each([
    [
      "saveAutoTrafficConfig",
      (a: RemoteConnectorRpc) => a.saveAutoTrafficConfig("CP", 2, cfg),
      "connector_settings.auto_traffic.save",
      { cpId: "CP", connectorId: 2, config: { a: 1 } },
    ],
    [
      "saveAutoMeterConfig",
      (a: RemoteConnectorRpc) => a.saveAutoMeterConfig("CP", 2, cfg),
      "connector_settings.auto_meter.save",
      { cpId: "CP", connectorId: 2, config: { a: 1 } },
    ],
    [
      "saveSocMeterSync",
      (a: RemoteConnectorRpc) => a.saveSocMeterSync("CP", 2, true),
      "connector_settings.soc_meter_sync.save",
      { cpId: "CP", connectorId: 2, enabled: true },
    ],
    [
      "getAutoTrafficConfig",
      (a: RemoteConnectorRpc) => a.getAutoTrafficConfig("CP", 2),
      "connector_settings.auto_traffic.get",
      { cpId: "CP", connectorId: 2 },
    ],
    [
      "getAutoMeterConfig",
      (a: RemoteConnectorRpc) => a.getAutoMeterConfig("CP", 2),
      "connector_settings.auto_meter.get",
      { cpId: "CP", connectorId: 2 },
    ],
    [
      "getSocMeterSync",
      (a: RemoteConnectorRpc) => a.getSocMeterSync("CP", 2),
      "connector_settings.soc_meter_sync.get",
      { cpId: "CP", connectorId: 2 },
    ],
  ])("%s", async (_name, call, method, params) => {
    const { api, runCpRpc, rpc } = setup();
    await call(api);
    expect(rpc).toHaveBeenCalledWith(method, params);
    expect(runCpRpc).not.toHaveBeenCalled();
  });

  it("an undefined answer of the getters becomes null", async () => {
    const { api } = setup();
    expect(await api.getAutoTrafficConfig("CP", 1)).toBeNull();
    expect(await api.getAutoMeterConfig("CP", 1)).toBeNull();
  });

  it("a stored value comes back as is, and a boolean false is not turned to null", async () => {
    const { api } = setup({ rpc: () => ({ enabled: true }) });
    expect(await api.getAutoMeterConfig("CP", 1)).toEqual({ enabled: true });
    const off = setup({ rpc: () => false });
    expect(await off.api.getSocMeterSync("CP", 1)).toBe(false);
  });
});

describe("applyDefaultEVSettings", () => {
  it("is one daemon-level call, never a per-connector override", async () => {
    const { api, rpc, runCpRpc } = setup();
    await api.applyDefaultEVSettings({ a: 1 } as never);
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith("ev_settings.apply_default", {
      settings: { a: 1 },
    });
    expect(runCpRpc).not.toHaveBeenCalled();
  });
});

describe("getters that read the snapshot", () => {
  const snapshot = {
    connectors: [
      { id: 1, evSettings: { x: 1 }, autoMeterValueConfig: { y: 2 } },
      { id: 2, evSettings: null, autoMeterValueConfig: null },
    ],
  };
  it("return the connector's settings", async () => {
    const { api } = setup({ snapshot });
    expect(await api.getEVSettings("CP", 1)).toEqual({ x: 1 });
    expect(await api.getAutoMeterValueConfig("CP", 1)).toEqual({ y: 2 });
  });
  it("return null for a null setting, an unknown connector and an unknown charge point", async () => {
    const { api } = setup({ snapshot });
    expect(await api.getEVSettings("CP", 2)).toBeNull();
    expect(await api.getEVSettings("CP", 9)).toBeNull();
    expect(await api.getAutoMeterValueConfig("CP", 9)).toBeNull();
    const none = setup({ snapshot: null });
    expect(await none.api.getEVSettings("CP", 1)).toBeNull();
  });
  it("make no rpc of their own", async () => {
    const { api, rpc, runCpRpc } = setup({ snapshot });
    await api.getEVSettings("CP", 1);
    expect(rpc).not.toHaveBeenCalled();
    expect(runCpRpc).not.toHaveBeenCalled();
  });
});

describe("getChargingProfiles", () => {
  it("asks for the connector and returns the list", async () => {
    const { api, runCpRpc } = setup({ runCpRpc: () => [{ id: 1 }] });
    expect(await api.getChargingProfiles("CP", 3)).toEqual([{ id: 1 }]);
    expect(runCpRpc).toHaveBeenCalledWith("CP", "get_charging_profiles", {
      connector: 3,
    });
  });
  it("an empty answer is an empty list", async () => {
    const { api } = setup();
    expect(await api.getChargingProfiles("CP", 3)).toEqual([]);
  });
});

describe("getStateHistory", () => {
  it("remembers the options for the reconnect refetch, even undefined", async () => {
    const { api, host } = setup();
    await api.getStateHistory("CP", { limit: 5 } as never);
    expect(host.activeStateHistory.get("CP")).toEqual({ limit: 5 });
    await api.getStateHistory("CP2");
    expect(host.activeStateHistory.has("CP2")).toBe(true);
    expect(host.activeStateHistory.get("CP2")).toBeUndefined();
  });

  it("sends options only when given", async () => {
    const a = setup();
    await a.api.getStateHistory("CP", { limit: 5 } as never);
    expect(a.runCpRpc).toHaveBeenCalledWith("CP", "get_state_history", {
      options: { limit: 5 },
    });
    const b = setup();
    await b.api.getStateHistory("CP");
    expect(b.runCpRpc).toHaveBeenCalledWith("CP", "get_state_history", {});
  });

  it("turns ISO timestamps into Dates and keeps other fields", async () => {
    const { api } = setup({
      runCpRpc: () => [{ timestamp: "2026-12-24T00:00:00.000Z", state: "x" }],
    });
    const [entry] = await api.getStateHistory("CP");
    expect(entry.timestamp).toEqual(new Date("2026-12-24T00:00:00.000Z"));
    expect((entry as unknown as { state: string }).state).toBe("x");
  });

  it("a missing timestamp becomes now", async () => {
    const { api } = setup({ runCpRpc: () => [{ state: "x" }] });
    const before = Date.now();
    const [entry] = await api.getStateHistory("CP");
    expect(entry.timestamp.getTime()).toBeGreaterThanOrEqual(before);
  });

  it("an empty answer is an empty list", async () => {
    const { api } = setup();
    expect(await api.getStateHistory("CP")).toEqual([]);
  });
});

describe("errors", () => {
  it("a failing rpc rejects the call", async () => {
    const { api } = setup({
      runCpRpc: () => {
        throw new Error("rpc failed");
      },
    });
    await expect(api.setConnectorMode("CP", 1, "manual")).rejects.toThrow(
      "rpc failed",
    );
  });
});
