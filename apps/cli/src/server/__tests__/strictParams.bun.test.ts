import { describe, expect, it } from "bun:test";
import { CPRegistry } from "../CPRegistry";
import { EventBus } from "../eventBus";
import { createRuntimeDeps, runRpc } from "../socketServer";
import { handleJsonCommand } from "../../jsonMode";
import type { ChargePointService } from "@ocpp-cp-simulator/client/interfaces/ChargePointService";

// SPEC-09: the daemon (Socket.IO, MCP and the CLI client share runRpc's
// parse) and JSON Lines refuse a key the method's schema does not declare.
function deps() {
  const bus = new EventBus();
  return createRuntimeDeps({ registry: new CPRegistry(bus, null), bus });
}

describe("strict params on the daemon (SPEC-09)", () => {
  it("refuses an unknown top-level key with invalid_params naming it", async () => {
    await expect(
      runRpc(deps(), { method: "server.info", params: { bogus: 1 } }),
    ).rejects.toMatchObject({
      code: "invalid_params",
      message: 'unknown param "bogus"',
    });
  });

  it("names a cpId put inside params", async () => {
    await expect(
      runRpc(deps(), {
        method: "start_transaction",
        params: { cpId: "CP1", connector: 1, tagId: "T" },
      }),
    ).rejects.toMatchObject({
      code: "invalid_params",
      message:
        'unknown param "cpId": cpId belongs beside "method", not inside "params"',
    });
  });

  it('keeps answering with "$lenient": true', async () => {
    expect(
      await runRpc(deps(), {
        method: "server.info",
        params: { bogus: 1, $lenient: true },
      }),
    ).toHaveProperty("version");
  });
});

describe("strict params on JSON Lines (SPEC-09)", () => {
  const authorized: unknown[][] = [];
  const target = {
    chargePointService: {
      authorize: async (...args: unknown[]) => {
        authorized.push(args);
      },
    } as unknown as ChargePointService,
    cpId: "CP1",
  };

  it("refuses a misspelled key instead of ignoring it", async () => {
    await expect(
      handleJsonCommand(target, {
        command: "authorize",
        params: { tagId: "T", idTokentype: "ISO14443" },
      }),
    ).rejects.toThrow('unknown param "idTokentype"');
  });

  it('runs the command with "$lenient": true', async () => {
    await handleJsonCommand(target, {
      command: "authorize",
      params: { tagId: "T", idTokentype: "ISO14443", $lenient: true },
    });
    expect(authorized).toHaveLength(1);
  });
});
