import { describe, expect, test } from "bun:test";
import { RpcFailure } from "@ocpp-cp-simulator/contracts/index";
import { VehicleCatalogError } from "@ocpp-cp-simulator/core/cp/domain/vehicle/VehicleCatalog";
import { VehicleProfileLimitError } from "@ocpp-cp-simulator/core/cp/infrastructure/persistence/VehicleProfileRepository";
import {
  deleteVehicleProfile,
  getCatalogVariant,
  listCatalogMakes,
  listCatalogVariants,
  listVehicleProfiles,
  saveVehicleProfile,
  searchCatalogModels,
  type VehicleRpcDeps,
} from "../vehicleRpc";

function deps(over: {
  profiles?: Record<string, unknown>;
  catalog?: Record<string, unknown> | null;
}): VehicleRpcDeps {
  return {
    vehicleProfiles: (over.profiles ?? {}) as never,
    vehicleCatalog: (over.catalog === undefined ? {} : over.catalog) as never,
  };
}

async function failure(fn: () => unknown): Promise<RpcFailure> {
  try {
    await fn();
  } catch (e) {
    return e as RpcFailure;
  }
  throw new Error("did not throw");
}

describe("vehicle profiles", () => {
  test("list returns what the repository lists", () => {
    const d = deps({ profiles: { list: () => [{ id: "a" }] } });
    expect(listVehicleProfiles(d)).toEqual([{ id: "a" }] as never);
  });

  test("save returns the saved profile", () => {
    const d = deps({
      profiles: { save: (p: unknown) => ({ ...(p as object), saved: true }) },
    });
    expect(saveVehicleProfile(d, { profile: { id: "a" } } as never)).toEqual({
      id: "a",
      saved: true,
    } as never);
  });

  test("the profile limit is invalid_params with its own message", async () => {
    const err = new VehicleProfileLimitError();
    const d = deps({
      profiles: {
        save: () => {
          throw err;
        },
      },
    });
    const e = await failure(() =>
      saveVehicleProfile(d, { profile: {} } as never),
    );
    expect(e).toBeInstanceOf(RpcFailure);
    expect(e.code).toBe("invalid_params");
    expect(e.message).toBe(err.message);
  });

  test("another save error passes through unchanged", async () => {
    const boom = new Error("disk full");
    const d = deps({
      profiles: {
        save: () => {
          throw boom;
        },
      },
    });
    const e = await failure(() =>
      saveVehicleProfile(d, { profile: {} } as never),
    );
    expect(e as unknown).toBe(boom);
  });

  test("delete answers ok, or not_found when nothing was deleted", async () => {
    const yes = deps({ profiles: { delete: () => true } });
    expect(deleteVehicleProfile(yes, { id: "a" })).toEqual({ ok: true });
    const no = deps({ profiles: { delete: () => false } });
    const e = await failure(() => deleteVehicleProfile(no, { id: "a" }));
    expect(e.code).toBe("not_found");
  });
});

describe("the catalog is off", () => {
  const off = deps({ catalog: null });
  const calls: [string, () => unknown][] = [
    ["listCatalogMakes", () => listCatalogMakes(off)],
    ["searchCatalogModels", () => searchCatalogModels(off, {} as never)],
    [
      "listCatalogVariants",
      () => listCatalogVariants(off, { modelId: "m" } as never),
    ],
    [
      "getCatalogVariant",
      () => getCatalogVariant(off, { variantId: "v" } as never),
    ],
  ];
  test.each(calls)(
    "%s is unavailable and names the switch",
    async (_name, call) => {
      const e = await failure(call);
      expect(e.code).toBe("unavailable");
      expect(e.message).toContain("--oed-base-url none");
    },
  );
});

describe("catalog calls", () => {
  test("pass their arguments through and return the answer", async () => {
    const seen: unknown[][] = [];
    const catalog = {
      listMakes: async () => (seen.push(["makes"]), ["Make"]),
      searchModels: async (p: unknown) => (seen.push(["search", p]), ["Model"]),
      listVariants: async (m: unknown, page: unknown) => (
        seen.push(["variants", m, page]),
        ["Var"]
      ),
      getVariant: async (v: unknown) => (seen.push(["variant", v]), { id: v }),
    };
    const d = deps({ catalog });
    expect(await listCatalogMakes(d)).toEqual(["Make"] as never);
    expect(await searchCatalogModels(d, { query: "x" } as never)).toEqual([
      "Model",
    ] as never);
    expect(
      await listCatalogVariants(d, { modelId: "m1", page: 2 } as never),
    ).toEqual(["Var"] as never);
    expect(await getCatalogVariant(d, { variantId: "v1" } as never)).toEqual({
      id: "v1",
    } as never);
    expect(seen).toEqual([
      ["makes"],
      ["search", { query: "x" }],
      ["variants", "m1", 2],
      ["variant", "v1"],
    ]);
  });

  test.each([
    ["unauthorized", "unauthorized"],
    ["not_found", "not_found"],
    ["rate_limited", "rate_limited"],
    ["timeout", "timeout"],
    ["invalid_request", "invalid_params"],
    ["not_configured", "unavailable"],
    ["unavailable", "unavailable"],
    ["network", "unavailable"],
    ["invalid_response", "unavailable"],
  ])("a %s catalog error becomes %s", async (kind, code) => {
    const d = deps({
      catalog: {
        listMakes: async () => {
          throw new VehicleCatalogError(kind as never, "catalog says no");
        },
      },
    });
    const e = await failure(() => listCatalogMakes(d));
    expect(e).toBeInstanceOf(RpcFailure);
    expect(e.code).toBe(code as never);
    expect(e.message).toBe("catalog says no");
  });

  test("a retry-after from a rate limit travels along", async () => {
    const d = deps({
      catalog: {
        listMakes: async () => {
          throw new VehicleCatalogError("rate_limited", "slow down", {
            retryAfterSeconds: 12,
          });
        },
      },
    });
    const e = await failure(() => listCatalogMakes(d));
    expect(e.retryAfterSeconds).toBe(12);
  });

  test("an error that is not a catalog error is not rewrapped", async () => {
    const boom = new TypeError("bug");
    const d = deps({
      catalog: {
        listMakes: async () => {
          throw boom;
        },
      },
    });
    expect((await failure(() => listCatalogMakes(d))) as unknown).toBe(boom);
  });
});
