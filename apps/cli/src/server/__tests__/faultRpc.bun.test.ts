import { describe, expect, it } from "bun:test";
import { CPRegistry } from "../CPRegistry";
import { EventBus } from "../eventBus";
import { createRuntimeDeps, runRpc } from "../socketServer";
import { createMcpHandler } from "../mcp/mcpServer";

/** #1154: fault.raise / fault.clear / fault.list on a real daemon runtime. */
const CP_ID = "CPFAULT";

function setup() {
  const bus = new EventBus();
  const registry = new CPRegistry(bus, null);
  const deps = createRuntimeDeps({ registry, bus });
  registry.create(
    {
      cpId: CP_ID,
      wsUrl: "ws://127.0.0.1:65534/never",
      connectors: 2,
      vendor: "test",
      model: "test",
      basicAuth: null,
    },
    { seedDefault: false },
  );
  return { deps, registry };
}

describe("fault.raise / fault.clear / fault.list (#1154)", () => {
  it("raises, lists and clears faults over RPC, with typed errors", async () => {
    const { deps, registry } = setup();
    try {
      expect(
        await runRpc(deps, {
          method: "fault.raise",
          params: { cpId: "nope", mrec: 1, connectorId: 1 },
        }),
      ).toEqual({ ok: false, error: "cp_not_found" });
      expect(
        await runRpc(deps, {
          method: "fault.raise",
          params: { cpId: CP_ID, connectorId: 1, mrec: 7 },
        }),
      ).toEqual({ ok: false, error: "unknown_mrec" });

      const raised = (await runRpc(deps, {
        method: "fault.raise",
        params: { cpId: CP_ID, connectorId: 1, mrec: 2, faultId: "rcd" },
      })) as {
        ok: true;
        fault: { errorCode: string; vendorErrorCode: string };
      };
      expect(raised).toMatchObject({
        ok: true,
        alreadyActive: false,
        transactionStopped: false,
        fault: {
          faultId: "rcd",
          connectorId: 1,
          errorCode: "GroundFailure",
          vendorErrorCode: "CX002",
          mrec: 2,
          severity: "fault",
        },
      });
      const statusOf = (id: number) =>
        registry
          .get(CP_ID)
          ?.getStatus()
          .connectors.find((c) => c.id === id)?.status;
      expect(statusOf(1)).toBe("Faulted");
      expect(statusOf(2)).not.toBe("Faulted");

      expect(
        await runRpc(deps, { method: "fault.list", params: { cpId: CP_ID } }),
      ).toMatchObject({ ok: true, faults: [{ faultId: "rcd" }] });

      expect(
        await runRpc(deps, { method: "fault.clear", params: { cpId: CP_ID } }),
      ).toEqual({ ok: false, error: "no_selector" });
      expect(
        await runRpc(deps, {
          method: "fault.clear",
          params: { cpId: CP_ID, faultId: "rcd" },
        }),
      ).toMatchObject({ ok: true, cleared: [{ faultId: "rcd" }] });
      expect(
        await runRpc(deps, { method: "fault.list", params: { cpId: CP_ID } }),
      ).toEqual({ ok: true, faults: [] });
      expect(statusOf(1)).not.toBe("Faulted");
    } finally {
      registry.remove(CP_ID);
    }
  });

  it("is available as MCP tools", async () => {
    const { deps, registry } = setup();
    try {
      const handler = createMcpHandler(deps);
      const call = async (name: string, args: Record<string, unknown>) => {
        const response = await handler(
          new Request("http://localhost/mcp", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Accept: "application/json, text/event-stream",
            },
            body: JSON.stringify({
              jsonrpc: "2.0",
              id: 1,
              method: "tools/call",
              params: { name, arguments: args },
            }),
          }),
        );
        return response.text();
      };
      expect(
        await call("fault_raise", { cpId: CP_ID, connectorId: 2, mrec: 3 }),
      ).toContain("CX003");
      expect(await call("fault_list", { cpId: CP_ID })).toContain("CX003");
      expect(await call("fault_clear", { cpId: CP_ID, all: true })).toContain(
        "cleared",
      );
    } finally {
      registry.remove(CP_ID);
    }
  });
});
