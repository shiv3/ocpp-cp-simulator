import { afterEach, describe, expect, it } from "bun:test";

import { BunSqliteDatabase } from "@ocpp-cp-simulator/core/cp/infrastructure/persistence/BunSqliteDatabase";
import { CLIChargePointService } from "../../service";
import { handleJsonCommand } from "../../jsonMode";
import { testCpInit } from "../../__tests__/testCpInit";
import { CPRegistry } from "../CPRegistry";
import { EventBus } from "../eventBus";
import { createMcpHandler } from "../mcp/mcpServer";
import { createRuntimeDeps, errorCodeFrom, runRpc } from "../socketServer";

/**
 * #537: `security_event_notification` on a station that is not connected, on
 * the real path from each surface to the message handler. A 2.x CALL of a
 * non-critical type is dropped, and every surface says so; a critical type is
 * queued (#552) and succeeds; 1.6 keeps answering success.
 */
function daemon(cpId: string, ocppVersion: string, withDatabase = false) {
  const bus = new EventBus();
  const database = withDatabase ? BunSqliteDatabase.open(":memory:") : null;
  const registry = new CPRegistry(bus, database);
  registry.create(testCpInit({ cpId, ocppVersion }));
  return {
    registry,
    deps: createRuntimeDeps({ registry, bus, database }),
  };
}

const REQUEST = {
  method: "security_event_notification",
  params: { type: "InvalidMessages" },
};

/** The security events a station holds for the next Accepted boot. */
function queuedSecurityEvents(chargePoint: {
  stationStore: { loadOutbox(): { action: string; payload: string }[] };
}): { type?: string }[] {
  return chargePoint.stationStore
    .loadOutbox()
    .filter((m) => m.action === "SecurityEventNotification")
    .map((m) => JSON.parse(m.payload) as { type?: string });
}

// A04.FR.02 (#552): a critical type is queued while offline, so the call succeeds.
const CRITICAL = { type: "SettingSystemTime" };

describe("security_event_notification on a station that is not connected", () => {
  const cleanups: (() => void)[] = [];
  afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
  });

  describe.each(["OCPP-2.0.1", "OCPP-2.1"])("%s", (version) => {
    it("answers disconnected on the control plane", async () => {
      const { registry, deps } = daemon("CP-SEC-RPC", version);
      cleanups.push(() => registry.shutdownAll());

      const error = await runRpc(deps, {
        cpId: "CP-SEC-RPC",
        ...REQUEST,
      }).catch((err: unknown) => err);

      expect(errorCodeFrom(error)).toBe("disconnected");
      expect((error as Error).message).toContain("not_connected");
    });

    it("answers disconnected on the MCP tool", async () => {
      const { registry, deps } = daemon("CP-SEC-MCP", version);
      cleanups.push(() => registry.shutdownAll());

      const response = await createMcpHandler(deps)(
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
            params: {
              name: "security_event_notification",
              arguments: { cpId: "CP-SEC-MCP", type: "InvalidMessages" },
            },
          }),
        }),
      );

      // The transport answers as an event stream.
      const text = await response.text();
      const data = text.split("\n").find((line) => line.startsWith("data: "));
      const body = JSON.parse(data!.slice("data: ".length)) as {
        result: { isError: boolean; content: { text: string }[] };
      };
      expect(body.result.isError).toBe(true);
      expect(body.result.content[0]?.text).toStartWith("disconnected: ");
    });

    it("fails in JSON Lines mode", async () => {
      const service = new CLIChargePointService(
        testCpInit({ cpId: "CP-SEC-JSON", ocppVersion: version }),
        null,
      );
      cleanups.push(() => service.cleanup());

      await expect(
        handleJsonCommand(service, {
          command: "security_event_notification",
          params: { type: "InvalidMessages" },
        }),
      ).rejects.toThrow("not_connected");
    });

    it("queues a critical type on the control plane and answers success", async () => {
      const { registry, deps } = daemon("CP-SEC-RPC-Q", version, true);
      cleanups.push(() => registry.shutdownAll());

      await runRpc(deps, {
        cpId: "CP-SEC-RPC-Q",
        method: "security_event_notification",
        params: CRITICAL,
      });

      const held = registry.get("CP-SEC-RPC-Q")?.chargePoint;
      expect(queuedSecurityEvents(held!)).toEqual([
        expect.objectContaining({ type: "SettingSystemTime" }),
      ]);
    });

    it("queues a critical type on the MCP tool and answers success", async () => {
      const { registry, deps } = daemon("CP-SEC-MCP-Q", version, true);
      cleanups.push(() => registry.shutdownAll());

      const response = await createMcpHandler(deps)(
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
            params: {
              name: "security_event_notification",
              arguments: { cpId: "CP-SEC-MCP-Q", ...CRITICAL },
            },
          }),
        }),
      );
      const text = await response.text();
      const data = text.split("\n").find((line) => line.startsWith("data: "));
      const body = JSON.parse(data!.slice("data: ".length)) as {
        result: { isError?: boolean };
      };
      expect(body.result.isError).toBeFalsy();
      expect(
        queuedSecurityEvents(registry.get("CP-SEC-MCP-Q")!.chargePoint),
      ).toEqual([expect.objectContaining({ type: "SettingSystemTime" })]);
    });

    it("queues a critical type in JSON Lines mode and succeeds", async () => {
      const service = new CLIChargePointService(
        testCpInit({ cpId: "CP-SEC-JSON-Q", ocppVersion: version }),
        BunSqliteDatabase.open(":memory:"),
      );
      cleanups.push(() => service.cleanup());

      await handleJsonCommand(service, {
        command: "security_event_notification",
        params: CRITICAL,
      });

      expect(queuedSecurityEvents(service.chargePoint)).toEqual([
        expect.objectContaining({ type: "SettingSystemTime" }),
      ]);
    });
  });

  it("still answers success on 1.6, where a non-critical type is suppressed before the boot is Accepted", async () => {
    const { registry, deps } = daemon("CP-SEC-16", "OCPP-1.6J", true);
    cleanups.push(() => registry.shutdownAll());

    await runRpc(deps, { cpId: "CP-SEC-16", ...REQUEST });

    expect(
      queuedSecurityEvents(registry.get("CP-SEC-16")!.chargePoint),
    ).toEqual([]);
  });
});
