import { z } from "zod";
import type { McpServer } from "mcp-lite";
import { METHODS } from "@ocpp-cp-simulator/contracts/index";
import { runRpc } from "../../socketServer";
import type { RuntimeSocketIoDeps } from "../../socketServer";
import { successResult, errorResult } from "./result";

export function registerFaultTools(
  mcp: McpServer,
  deps: RuntimeSocketIoDeps,
): void {
  mcp.tool("fault_raise", {
    description:
      "Raise a hardware fault on a connector or the station (#1154). Give an mrec number (MREC table: ConnectorLockFailure, GroundFailure, ... with CXnnn tech codes) or an errorCode. severity fault (default) makes the connector Faulted and stops its running transaction; warning only reports the error. OCPP 1.6 reports it in StatusNotification errorCode / vendorErrorCode, 2.x in a NotifyEvent. Errors: cp_not_found, unknown_connector, unknown_mrec, no_fault_code, duplicate_fault_id, unsupported_transport, powered_off.",
    inputSchema: z.object({
      cpId: z.string().describe("Charge point id"),
      ...METHODS["fault.raise"].params.omit({ cpId: true }).shape,
    }),
    handler: async (args) => {
      try {
        return successResult(
          await runRpc(deps, { method: "fault.raise", params: args }),
        );
      } catch (err) {
        return errorResult(err);
      }
    },
  });

  mcp.tool("fault_clear", {
    description:
      "Clear active faults (#1154) by faultId, by connectorId and / or mrec, or all. A connector leaves Faulted when its last blocking fault clears; a stopped transaction does not resume. Errors: cp_not_found, no_selector, fault_not_found, powered_off.",
    inputSchema: z.object({
      cpId: z.string().describe("Charge point id"),
      ...METHODS["fault.clear"].params.omit({ cpId: true }).shape,
    }),
    handler: async (args) => {
      try {
        return successResult(
          await runRpc(deps, { method: "fault.clear", params: args }),
        );
      } catch (err) {
        return errorResult(err);
      }
    },
  });

  mcp.tool("fault_list", {
    description: "List the active hardware faults of a charge point (#1154).",
    inputSchema: z.object({
      cpId: z.string().describe("Charge point id"),
    }),
    handler: async (args) => {
      try {
        return successResult(
          await runRpc(deps, { method: "fault.list", params: args }),
        );
      } catch (err) {
        return errorResult(err);
      }
    },
  });
}
