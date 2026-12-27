import { McpServer, StreamableHttpTransport } from "mcp-lite";
import { z } from "zod";
import { registerSchemaResources } from "./schemaResources";
import { registerTools } from "./tools";
import type { Principal } from "../authz";
import type { RuntimeSocketIoDeps } from "../socketServer";
import { appVersion } from "../../appVersion";

/** The handler of `POST /mcp`; each caller's tools act as that caller. */
export function createMcpHandler(
  deps: RuntimeSocketIoDeps,
): (req: Request, principal?: Principal) => Promise<Response> {
  const own = handlerFor(deps);
  const others = new Map<string, (req: Request) => Promise<Response>>();
  return (req, principal = deps.principal) => {
    if (principal === deps.principal) return own(req);
    let handler = others.get(principal.id);
    if (!handler) {
      handler = handlerFor({ ...deps, principal });
      others.set(principal.id, handler);
    }
    return handler(req);
  };
}

function handlerFor(
  deps: RuntimeSocketIoDeps,
): (req: Request) => Promise<Response> {
  const mcp = new McpServer({
    name: "ocpp-cp-simulator",
    // Reported as serverInfo.version on initialize. Was a hard-coded "0.0.0",
    // so an MCP client could not tell which build it was driving.
    version: appVersion(),
    schemaAdapter: (schema) => z.toJSONSchema(schema as z.ZodType),
    logger: {
      error: console.error,
      warn: console.warn,
      info: () => {},
      debug: () => {},
    },
  });

  registerTools(mcp, deps);
  registerSchemaResources(mcp);

  const transport = new StreamableHttpTransport();
  return transport.bind(mcp);
}
