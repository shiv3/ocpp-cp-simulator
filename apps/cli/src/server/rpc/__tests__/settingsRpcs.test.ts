import { describe, expect, it } from "vitest";
import { RpcFailure } from "@ocpp-cp-simulator/contracts/index";
import {
  ConfigurationWriteRejectedError,
  UnknownConfigurationKeyError,
} from "@ocpp-cp-simulator/core/cp/domain/charge-point/configurationAccess";
import { TIMELINE_FORMAT_VERSION } from "@ocpp-cp-simulator/core/cp/application/services/OperationalTimeline";
import type { RuntimeSocketIoDeps } from "../../socketServer";
import type { RegistryChargePointService } from "../../RegistryChargePointService";
import {
  getConfig,
  getConfigKeys,
  getTimeline,
  listChargingSessions,
  listScenarioRuns,
  saveConfig,
  saveNetworkSimCp,
  saveNetworkSimGlobal,
  setConfigKey,
} from "../settingsRpcs";

// The daemon settings RPCs (rpc/settingsRpcs.ts) on a fake service, against
// docs/concepts/control-plane.md, docs/concepts/charging-sessions.md
// ("Control plane", "Fleet-wide (#489)") and docs/entities/mcp-endpoint.md.

type Calls = Array<[string, unknown[]]>;

function deps(overrides: Record<string, (...args: never[]) => unknown> = {}) {
  const calls: Calls = [];
  const emitted: unknown[] = [];
  const record =
    (name: string, answer: (...args: never[]) => unknown = () => undefined) =>
    (...args: never[]) => {
      calls.push([name, args]);
      return answer(...args);
    };
  const names = [
    "loadConfig",
    "saveConfig",
    "saveNetworkSimGlobal",
    "saveNetworkSimCp",
    "listScenarioRuns",
    "getOperationalTimeline",
    "listChargingSessions",
    "listFleetChargingSessions",
    "getConfigurationKeys",
    "setConfigurationKey",
  ];
  const service = Object.fromEntries(
    names.map((n) => [n, record(n, overrides[n])]),
  ) as unknown as RegistryChargePointService;
  const d = {
    chargePointService: service,
    registryEvents: { emitConfigChanged: (c: unknown) => emitted.push(c) },
  } as unknown as RuntimeSocketIoDeps;
  return { d, service, calls, emitted };
}

async function failure(p: Promise<unknown>): Promise<RpcFailure> {
  const err = await p.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(RpcFailure);
  return err as RpcFailure;
}

const CONFIG = {
  wsURL: "ws://user:secret@csms.test/ocpp",
  basicAuthSettings: { enabled: true, username: "u", password: "p" },
};

describe("config.get / config.save", () => {
  it("config.get never returns the basic auth password", async () => {
    const { service } = deps({ loadConfig: () => CONFIG });
    const out = (await getConfig(service)) as {
      basicAuthSettings: Record<string, unknown>;
      wsURL: string;
    };
    expect(out.basicAuthSettings).toEqual({ enabled: true, username: "u" });
    expect(out.wsURL).not.toContain("secret");
  });

  it("config.get is null when nothing is stored", async () => {
    const { service } = deps({ loadConfig: () => null });
    expect(await getConfig(service)).toBeNull();
  });

  it("config.save stores, then announces the stored config", async () => {
    const { d, calls, emitted } = deps({ loadConfig: () => CONFIG });
    await expect(saveConfig(d, { config: CONFIG } as never)).resolves.toEqual({
      ok: true,
    });
    expect(calls.map(([n]) => n)).toEqual(["saveConfig", "loadConfig"]);
    expect(emitted).toEqual([CONFIG]);
  });
});

describe("network_sim.*.save", () => {
  it("a config the manager refuses is invalid_params with its message", async () => {
    const refuse = () => {
      throw new Error("latency.ms must be >= 0");
    };
    const { d } = deps({
      saveNetworkSimGlobal: refuse,
      saveNetworkSimCp: refuse,
    });
    for (const p of [
      saveNetworkSimGlobal(d, { config: {} } as never),
      saveNetworkSimCp(d, { cpId: "CP1", config: {} } as never),
    ]) {
      const err = await failure(p);
      expect(err.code).toBe("invalid_params");
      expect(err.message).toBe("latency.ms must be >= 0");
    }
  });
});

describe("scenario.runs.list and timeline.get", () => {
  it("scenario.runs.list pages 50 by default", async () => {
    const { d, calls } = deps({ listScenarioRuns: () => ({ runs: [] }) });
    await listScenarioRuns(d, { cpId: "CP1" } as never);
    expect(calls[0][1][0]).toMatchObject({ cpId: "CP1", limit: 50 });
  });

  // control-plane.md: "{ version, entries, total }"; unknown cpId not_found.
  it("timeline.get answers with the format version, and not_found for an unknown cpId", async () => {
    const page = { entries: [], total: 0 };
    const ok = deps({ getOperationalTimeline: () => page });
    await expect(
      getTimeline(ok.d, { cpId: "CP1", limit: 5 } as never),
    ).resolves.toEqual({ version: TIMELINE_FORMAT_VERSION, ...page });
    expect(ok.calls[0][1]).toEqual(["CP1", { limit: 5 }]);
    const missing = deps({
      getOperationalTimeline: () => {
        throw new Error("cpId not found: X");
      },
    });
    expect(
      (await failure(getTimeline(missing.d, { cpId: "X" } as never))).code,
    ).toBe("not_found");
  });
});

describe("sessions.list", () => {
  const empty = () => ({ sessions: [], total: 0 });

  it("labels together with cpId is refused with invalid_params", async () => {
    const { d, calls } = deps({ listChargingSessions: empty });
    const err = await failure(
      listChargingSessions(d, { cpId: "CP1", labels: { site: "a" } } as never),
    );
    expect(err.code).toBe("invalid_params");
    expect(calls).toEqual([]);
  });

  it("with cpId lists one charge point, 50 by default", async () => {
    const { d, calls } = deps({ listChargingSessions: empty });
    await listChargingSessions(d, { cpId: "CP1" } as never);
    expect(calls).toEqual([["listChargingSessions", ["CP1", { limit: 50 }]]]);
  });

  it("without cpId lists the fleet, narrowed by labels", async () => {
    const { d, calls } = deps({ listFleetChargingSessions: empty });
    await listChargingSessions(d, {
      labels: { site: "a" },
      limit: 10,
    } as never);
    expect(calls).toEqual([
      ["listFleetChargingSessions", [{ limit: 10, labels: { site: "a" } }]],
    ]);
  });

  // charging-sessions.md: ISO 8601 with a zone designator, "+09:00 accepted".
  it("startedFrom / startedTo with a zone offset are compared in the stored UTC form", async () => {
    const { d, calls } = deps({ listChargingSessions: empty });
    await listChargingSessions(d, {
      cpId: "CP1",
      startedFrom: "2026-11-08T09:00:00+09:00",
      startedTo: "2026-11-09T00:00:00Z",
    } as never);
    expect(calls[0][1][1]).toEqual({
      startedFrom: "2026-11-08T00:00:00.000Z",
      startedTo: "2026-11-09T00:00:00.000Z",
      limit: 50,
    });
  });

  it("an unknown cpId is not_found", async () => {
    const { d } = deps({
      listChargingSessions: () => {
        throw new Error("cpId not found: X");
      },
    });
    expect(
      (await failure(listChargingSessions(d, { cpId: "X" } as never))).code,
    ).toBe("not_found");
  });
});

describe("cp.config_keys.get / set (#612)", () => {
  it("get copies the keys and the unknown names", async () => {
    const list = { keys: [{ key: "A", value: "1" }], unknown: ["B"] };
    const { d } = deps({ getConfigurationKeys: () => list });
    const out = await getConfigKeys(d, {
      cpId: "CP1",
      keys: ["A", "B"],
    } as never);
    expect(out).toEqual(list);
    expect(out.keys).not.toBe(list.keys);
  });

  // mcp-endpoint.md set_config_key: "not_found for an unknown key,
  // invalid_params for a read-only key or a refused value".
  it("set answers { key, status }; an unknown key is not_found, a read-only key or refused value invalid_params", async () => {
    const ok = deps({ setConfigurationKey: () => "Accepted" });
    await expect(
      setConfigKey(ok.d, { cpId: "CP1", key: "K", value: "1" } as never),
    ).resolves.toEqual({ key: "K", status: "Accepted" });

    const cases: Array<[Error, string]> = [
      [new UnknownConfigurationKeyError("K"), "not_found"],
      [new ConfigurationWriteRejectedError("K", "read_only"), "invalid_params"],
      [
        new ConfigurationWriteRejectedError("K", "invalid_value"),
        "invalid_params",
      ],
    ];
    for (const [error, code] of cases) {
      const { d } = deps({
        setConfigurationKey: () => {
          throw error;
        },
      });
      const err = await failure(
        setConfigKey(d, { cpId: "CP1", key: "K", value: "x" } as never),
      );
      expect(err.code).toBe(code);
    }
  });
});
