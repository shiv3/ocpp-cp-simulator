import { describe, expect, it } from "vitest";
import { PowerStateError } from "@ocpp-cp-simulator/core/cp/domain/charge-point/ChargePoint";
import { RegistryNetworkOps } from "../registryNetworkOps";
import type { CPRegistry } from "../CPRegistry";

// The error answers of the daemon's network-sim, modem and power RPCs
// (RegistryNetworkOps), on a fake registry:
// - docs/concepts/network-simulation.md, `network_sim.disconnect.trigger`:
//   "Errors: cp_not_found, soap_unsupported, sim_disabled, rule_not_manual,
//   not_connected" (the last three come from the manager);
// - docs/concepts/cellular-modem.md: a station without a modem model answers
//   `no_modem_model`, an unknown one `cp_not_found`;
// - power loss / restore answer a PowerStateError with its code.

function ops(services: Record<string, Record<string, unknown>>) {
  const triggered: Array<[string, string]> = [];
  const manager = {
    triggerDisconnect: (cpId: string, ruleId: string) => {
      triggered.push([cpId, ruleId]);
      return { ok: false, error: "rule_not_manual" };
    },
  };
  const registry = {
    has: (id: string) => id in services,
    get: (id: string) => services[id],
    getNetworkSimManager: () => manager,
  } as unknown as CPRegistry;
  return { ops: new RegistryNetworkOps(registry), triggered };
}

const ws = { isSoapChargePoint: () => false };
const soap = { isSoapChargePoint: () => true };

describe("triggerNetworkSimDisconnect", () => {
  it("answers cp_not_found for an unknown station and soap_unsupported for a SOAP one, without asking the manager", async () => {
    const t = ops({ SOAP: soap });
    await expect(
      t.ops.triggerNetworkSimDisconnect("NONE", "r"),
    ).resolves.toEqual({ ok: false, error: "cp_not_found" });
    await expect(
      t.ops.triggerNetworkSimDisconnect("SOAP", "r"),
    ).resolves.toEqual({ ok: false, error: "soap_unsupported" });
    expect(t.triggered).toEqual([]);
  });

  it("passes the manager's answer through for an OCPP-J station", async () => {
    const t = ops({ CP1: ws });
    await expect(
      t.ops.triggerNetworkSimDisconnect("CP1", "r1"),
    ).resolves.toEqual({ ok: false, error: "rule_not_manual" });
    expect(t.triggered).toEqual([["CP1", "r1"]]);
  });
});

describe("modem", () => {
  it("getModem: cp_not_found, no_modem_model, or the modem state", async () => {
    const t = ops({
      BARE: { modemState: () => null },
      LTE: { modemState: () => ({ registration: "home" }) },
    });
    await expect(t.ops.getModem("NONE")).resolves.toEqual({
      ok: false,
      error: "cp_not_found",
    });
    await expect(t.ops.getModem("BARE")).resolves.toEqual({
      ok: false,
      error: "no_modem_model",
    });
    await expect(t.ops.getModem("LTE")).resolves.toEqual({
      ok: true,
      modem: { registration: "home" },
    });
  });

  it("modemCommand: cp_not_found for an unknown station", async () => {
    const t = ops({});
    await expect(
      t.ops.modemCommand("NONE", { command: "detach" } as never),
    ).resolves.toEqual({ ok: false, error: "cp_not_found" });
  });
});

describe("power loss and restore", () => {
  it("powerLoss reports the number of interrupted transactions", async () => {
    const t = ops({
      CP1: { powerLoss: () => ({ transactions: [{}, {}] }) },
    });
    await expect(t.ops.powerLoss("CP1")).resolves.toEqual({
      ok: true,
      transactions: 2,
    });
  });

  it("a PowerStateError becomes its code; an unknown station is cp_not_found", async () => {
    const t = ops({
      OFF: {
        powerLoss: () => {
          throw new PowerStateError("already_powered_off");
        },
        powerRestore: () => {
          throw new PowerStateError("not_powered_off");
        },
      },
    });
    await expect(t.ops.powerLoss("OFF")).resolves.toEqual({
      ok: false,
      error: "already_powered_off",
    });
    await expect(t.ops.powerRestore("OFF")).resolves.toEqual({
      ok: false,
      error: "not_powered_off",
    });
    await expect(t.ops.powerLoss("NONE")).resolves.toEqual({
      ok: false,
      error: "cp_not_found",
    });
    await expect(t.ops.powerRestore("NONE")).resolves.toEqual({
      ok: false,
      error: "cp_not_found",
    });
  });

  it("any other error is not turned into an answer", async () => {
    const t = ops({
      BAD: {
        powerLoss: () => {
          throw new Error("disk full");
        },
        powerRestore: () => {
          throw new Error("disk full");
        },
      },
    });
    await expect(t.ops.powerLoss("BAD")).rejects.toThrow("disk full");
    await expect(t.ops.powerRestore("BAD")).rejects.toThrow("disk full");
  });

  it("powerRestore spreads the service's answer after ok", async () => {
    const t = ops({ CP1: { powerRestore: () => ({ rebooted: true }) } });
    await expect(t.ops.powerRestore("CP1")).resolves.toEqual({
      ok: true,
      rebooted: true,
    });
  });
});
