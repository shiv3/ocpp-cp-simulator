import { describe, expect, test } from "bun:test";
import { RpcFailure } from "@ocpp-cp-simulator/contracts/index";
import { ScenarioNotRunnableError } from "@ocpp-cp-simulator/core/cp/application/scenario/scenarioPreflight";
import { InvalidAuthorizationCacheSeedError } from "@ocpp-cp-simulator/core/cp/domain/auth/AuthorizationCacheSeed";
import {
  ConfigurationWriteRejectedError,
  UnknownConfigurationKeyError,
} from "@ocpp-cp-simulator/core/cp/domain/charge-point/configurationAccess";
import { InvalidEvSettingsPatchError } from "@ocpp-cp-simulator/core/cp/domain/connector/EVSettings";
import {
  OcppCallNoAnswerError,
  OcppCallRejectedError,
} from "@ocpp-cp-simulator/core/cp/domain/errors/OcppCallErrors";
import { ScenarioRunStateError } from "@ocpp-cp-simulator/core/cp/domain/errors/ScenarioRunStateError";
import { OcppSecurityProfileConfigError } from "@ocpp-cp-simulator/core/cp/infrastructure/transport/wsUrlWithBasic";
import {
  BehaviorNotLoadableError,
  BehaviorParamsError,
  UnknownBehaviorError,
} from "../../behavior/BehaviorLibrary";
import {
  classifyFacadeError,
  requireChargePointSnapshot,
  requireFacadeCpId,
  runFacadeOperation,
} from "../rpc/facadeErrors";

const classified = (err: unknown) => classifyFacadeError(err);

describe("classifyFacadeError: caller mistakes are invalid_params", () => {
  test.each([
    [
      "security profile config",
      new OcppSecurityProfileConfigError("authorizationKey is required"),
    ],
    ["unknown behavior id", new UnknownBehaviorError(["x"], ["a", "b"])],
    ["behavior params", new BehaviorParamsError("bad param")],
    [
      "behavior not loadable",
      new BehaviorNotLoadableError("needs a capability"),
    ],
    ["ev settings patch", new InvalidEvSettingsPatchError(["maxPower"])],
    [
      "configuration write",
      new ConfigurationWriteRejectedError("HeartbeatInterval", "read_only"),
    ],
    ["cache seed", new InvalidAuthorizationCacheSeedError("duplicate idToken")],
    [
      "scenario run state",
      new ScenarioRunStateError("scenario s is not running"),
    ],
    [
      "scenario that cannot run",
      new ScenarioNotRunnableError("s already exists", {
        errors: ["missingStart"],
        warnings: [],
      }),
    ],
    [
      "ocpp call refused",
      new OcppCallRejectedError("schema_invalid" as never, "payload invalid"),
    ],
  ])("%s", (_name, err) => {
    const out = classified(err);
    expect(out).toBeInstanceOf(RpcFailure);
    expect(out?.code).toBe("invalid_params");
    expect(out?.message).toBe((err as Error).message);
  });

  test("an unknown behavior id names the loaded ones", () => {
    expect(
      classified(new UnknownBehaviorError(["x"], ["a", "b"]))?.message,
    ).toContain('"x"');
    expect(
      classified(new UnknownBehaviorError(["x"], ["a", "b"]))?.message,
    ).toContain("loaded behaviors");
  });
});

describe("classifyFacadeError: other words", () => {
  test("an unknown configuration key is not_found", () => {
    const out = classified(new UnknownConfigurationKeyError("Nope"));
    expect(out?.code).toBe("not_found");
    expect(out?.message).toBe("unknown configuration key: Nope");
  });

  test("an id that exists already is invalid_params with an empty message", () => {
    const out = classified(new Error("cpId already exists: CP1"));
    expect(out?.code).toBe("invalid_params");
    expect(out?.message).toBe("");
  });

  test("an unknown charge point is not_found with an empty message", () => {
    for (const text of [
      "cpId not found: X",
      "CP1 not registered in LocalChargePointService",
    ]) {
      const out = classified(new Error(text));
      expect(out?.code).toBe("not_found");
      expect(out?.message).toBe("");
    }
  });

  test("a refused or timed out connect is connect_failed and keeps the reason", () => {
    for (const text of [
      "Connection failed: code=1006 reason=refused",
      "Connection timeout after 5000ms",
    ]) {
      const out = classified(new Error(text));
      expect(out?.code).toBe("connect_failed");
      expect(out?.message).toBe(text);
    }
  });

  test("an expert call with no answer is timeout or disconnected by its reason", () => {
    expect(
      classified(new OcppCallNoAnswerError("timeout", "no reply"))?.code,
    ).toBe("timeout");
    expect(
      classified(new OcppCallNoAnswerError("dropped", "socket closed"))?.code,
    ).toBe("disconnected");
  });

  test("an already typed failure passes through as the same object", () => {
    const f = new RpcFailure("rate_limited", "slow");
    expect(classified(f)).toBe(f);
  });

  test("a genuine fault and a non-error are left unclassified", () => {
    expect(classified(new Error("boom"))).toBeNull();
    expect(classified(new TypeError("x is undefined"))).toBeNull();
    expect(classified("a string")).toBeNull();
    expect(classified(undefined)).toBeNull();
    expect(classified({ message: "already exists" })).toBeNull();
  });
});

describe("runFacadeOperation", () => {
  test("returns the value of a sync or async operation", async () => {
    expect(await runFacadeOperation(() => 5)).toBe(5);
    expect(await runFacadeOperation(async () => "ok")).toBe("ok");
  });

  test("rethrows a typed failure untouched", async () => {
    const f = new RpcFailure("not_found", "");
    await expect(
      runFacadeOperation(() => {
        throw f;
      }),
    ).rejects.toBe(f);
  });

  test("turns a classified error into its RpcFailure", async () => {
    await expect(
      runFacadeOperation(async () => {
        throw new UnknownConfigurationKeyError("K");
      }),
    ).rejects.toMatchObject({ code: "not_found" });
  });

  test("an unclassified error propagates as is", async () => {
    const boom = new Error("boom");
    await expect(
      runFacadeOperation(() => {
        throw boom;
      }),
    ).rejects.toBe(boom);
  });

  test("a bad security profile config is logged on the daemon without more than its message", async () => {
    const warnings: string[] = [];
    const real = console.warn;
    console.warn = (...a: unknown[]) => void warnings.push(a.join(" "));
    try {
      await expect(
        runFacadeOperation(() => {
          throw new OcppSecurityProfileConfigError(
            "authorizationKey is required",
          );
        }),
      ).rejects.toMatchObject({ code: "invalid_params" });
    } finally {
      console.warn = real;
    }
    expect(warnings).toEqual([
      "[server] rejected charge point config: authorizationKey is required",
    ]);
  });
});

describe("requireFacadeCpId", () => {
  test("returns the id when there is one", () => {
    expect(requireFacadeCpId({ cpId: "CP1", cpIdInParams: false })).toBe("CP1");
  });

  test("a missing id is invalid_params, not not_found", () => {
    try {
      requireFacadeCpId({ cpId: undefined, cpIdInParams: false });
      throw new Error("no throw");
    } catch (e) {
      expect((e as RpcFailure).code).toBe("invalid_params");
      expect((e as RpcFailure).message).toBe("missing cpId");
    }
  });

  test("an id found inside params says where it belongs", () => {
    try {
      requireFacadeCpId({ cpId: undefined, cpIdInParams: true });
      throw new Error("no throw");
    } catch (e) {
      expect((e as RpcFailure).code).toBe("invalid_params");
      expect((e as RpcFailure).message).toBe(
        'missing cpId: it belongs beside "method", not inside "params"',
      );
    }
  });

  test("an empty id counts as missing", () => {
    expect(() => requireFacadeCpId({ cpId: "", cpIdInParams: false })).toThrow(
      "missing cpId",
    );
  });
});

describe("requireChargePointSnapshot", () => {
  test("returns the snapshot", async () => {
    const svc = { getChargePoint: async () => ({ id: "CP1" }) } as never;
    expect(await requireChargePointSnapshot(svc, "CP1")).toEqual({
      id: "CP1",
    } as never);
  });

  test("no snapshot is not_found", async () => {
    const svc = { getChargePoint: async () => null } as never;
    await expect(requireChargePointSnapshot(svc, "CP1")).rejects.toMatchObject({
      code: "not_found",
    });
  });

  test("an error of the lookup is classified", async () => {
    const svc = {
      getChargePoint: async () => {
        throw new Error("cpId not found: CP1");
      },
    } as never;
    await expect(requireChargePointSnapshot(svc, "CP1")).rejects.toMatchObject({
      code: "not_found",
    });
  });
});
