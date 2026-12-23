import { describe, expect, test } from "bun:test";
import { PowerStateError } from "@ocpp-cp-simulator/core/cp/domain/charge-point/ChargePoint";
import type { CPRegistry } from "../CPRegistry";
import { RegistryNetworkOps } from "../registryNetworkOps";

function setup(
  opts: {
    services?: Record<string, Record<string, unknown>>;
    manager?: Record<string, unknown>;
  } = {},
) {
  const services = opts.services ?? {};
  const manager = opts.manager ?? {};
  const registry = {
    has: (id: string) => id in services,
    get: (id: string) => services[id],
    getNetworkSimManager: () => manager,
  } as unknown as CPRegistry;
  return new RegistryNetworkOps(registry);
}

describe("network sim layers", () => {
  test("the global layer is read and written through the manager", async () => {
    const saved: unknown[] = [];
    const ops = setup({
      manager: {
        getGlobal: () => ({ g: 1 }),
        saveGlobal: (c: unknown) => saved.push(c),
      },
    });
    expect(await ops.getNetworkSimGlobal()).toEqual({ g: 1 } as never);
    await ops.saveNetworkSimGlobal({ g: 2 } as never);
    await ops.saveNetworkSimGlobal(null);
    expect(saved).toEqual([{ g: 2 }, null]);
  });

  test("a charge point's layer comes with the resolved config", async () => {
    const saved: unknown[][] = [];
    const ops = setup({
      manager: {
        getCp: (id: string) => ({ own: id }),
        resolveFor: (id: string) => ({ resolved: id }),
        saveCp: (...a: unknown[]) => saved.push(a),
      },
    });
    expect(await ops.getNetworkSimCp("CP1")).toEqual({
      config: { own: "CP1" },
      resolved: { resolved: "CP1" },
    } as never);
    await ops.saveNetworkSimCp("CP1", null);
    expect(saved).toEqual([["CP1", null]]);
  });

  test("cellular policies go through the manager", async () => {
    const saved: unknown[] = [];
    const ops = setup({
      manager: {
        getCellular: () => ({ p: 1 }),
        saveCellular: (p: unknown) => saved.push(p),
        cellularStatus: () => ({ s: 1 }),
      },
    });
    expect(ops.getCellularPolicies()).toEqual({ p: 1 } as never);
    await ops.saveCellularPolicies(null);
    expect(saved).toEqual([null]);
    expect(ops.getCellularStatus()).toEqual({ s: 1 } as never);
  });
});

describe("triggerNetworkSimDisconnect", () => {
  test("an unknown charge point is cp_not_found", async () => {
    expect(await setup().triggerNetworkSimDisconnect("X", "r")).toEqual({
      ok: false,
      error: "cp_not_found",
    });
  });

  test("a SOAP charge point is soap_unsupported", async () => {
    const ops = setup({ services: { CP1: { isSoapChargePoint: () => true } } });
    expect(await ops.triggerNetworkSimDisconnect("CP1", "r")).toEqual({
      ok: false,
      error: "soap_unsupported",
    });
  });

  test("otherwise the manager decides", async () => {
    const ops = setup({
      services: { CP1: { isSoapChargePoint: () => false } },
      manager: {
        triggerDisconnect: (cp: string, rule: string) => ({
          ok: true,
          cp,
          rule,
        }),
      },
    });
    expect(await ops.triggerNetworkSimDisconnect("CP1", "rule-1")).toEqual({
      ok: true,
      cp: "CP1",
      rule: "rule-1",
    } as never);
  });
});

describe("modem", () => {
  test("getModem tells an unknown charge point from one without a modem model", async () => {
    const ops = setup({
      services: {
        A: { modemState: () => undefined },
        B: { modemState: () => ({ m: 1 }) },
      },
    });
    expect(await ops.getModem("NOPE")).toEqual({
      ok: false,
      error: "cp_not_found",
    });
    expect(await ops.getModem("A")).toEqual({
      ok: false,
      error: "no_modem_model",
    });
    expect(await ops.getModem("B")).toEqual({
      ok: true,
      modem: { m: 1 },
    } as never);
  });

  test("modemCommand is the charge point's answer, or cp_not_found", async () => {
    const ops = setup({
      services: {
        A: { modemCommand: (c: unknown) => ({ ok: true, echoed: c }) },
      },
    });
    expect(await ops.modemCommand("A", { op: "x" } as never)).toEqual({
      ok: true,
      echoed: { op: "x" },
    } as never);
    expect(await ops.modemCommand("NOPE", {} as never)).toEqual({
      ok: false,
      error: "cp_not_found",
    });
  });
});

describe("power loss and restore", () => {
  test("powerLoss counts the interrupted transactions", async () => {
    const ops = setup({
      services: { A: { powerLoss: () => ({ transactions: [1, 2, 3] }) } },
    });
    expect(await ops.powerLoss("A")).toEqual({ ok: true, transactions: 3 });
  });

  test("powerLoss passes the options and reports an unknown charge point", async () => {
    let seen: unknown;
    const ops = setup({
      services: {
        A: {
          powerLoss: (o: unknown) => {
            seen = o;
            return { transactions: [] };
          },
        },
      },
    });
    await ops.powerLoss("A", { x: 1 } as never);
    expect(seen).toEqual({ x: 1 });
    expect(await ops.powerLoss("NOPE")).toEqual({
      ok: false,
      error: "cp_not_found",
    });
  });

  test("a power state error becomes its code, any other error is rethrown", async () => {
    const stateErr = Object.create(PowerStateError.prototype, {
      code: { value: "already_off" },
    });
    const ops = setup({
      services: {
        A: {
          powerLoss: () => {
            throw stateErr;
          },
          powerRestore: () => {
            throw stateErr;
          },
        },
        B: {
          powerLoss: () => {
            throw new Error("boom");
          },
          powerRestore: () => {
            throw new Error("boom");
          },
        },
      },
    });
    expect(await ops.powerLoss("A")).toEqual({
      ok: false,
      error: "already_off",
    });
    expect(await ops.powerRestore("A")).toEqual({
      ok: false,
      error: "already_off",
    });
    await expect(ops.powerLoss("B")).rejects.toThrow("boom");
    await expect(ops.powerRestore("B")).rejects.toThrow("boom");
  });

  test("powerRestore merges the result of the charge point after ok: true", async () => {
    const ops = setup({
      services: { A: { powerRestore: () => ({ resumed: 2 }) } },
    });
    expect(await ops.powerRestore("A")).toEqual({
      ok: true,
      resumed: 2,
    } as never);
    expect(await ops.powerRestore("NOPE")).toEqual({
      ok: false,
      error: "cp_not_found",
    });
  });
});
