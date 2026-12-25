/* eslint-disable @typescript-eslint/no-explicit-any -- ack payloads are loosely typed in tests */
// #979: the authorization seam at every control-plane entry point, tested at
// the server boundary (no UI). Today's authentication modes map to a
// principal with every permission, so the default cases must behave exactly
// as before; a narrower principal is refused fail-closed.
import { afterEach, describe, expect, it } from "bun:test";
import type { Socket } from "socket.io-client";

import {
  CONTROL_PERMISSIONS,
  ROLE_PRESETS,
} from "@ocpp-cp-simulator/contracts/controlPlaneAccess";
import { METHODS } from "@ocpp-cp-simulator/contracts/index";
import {
  LOCAL_PRINCIPAL,
  canCallMethod,
  canSubscribe,
  principalForAuthMode,
  principalWith,
  type Principal,
} from "../authz";
import { CPRegistry } from "../CPRegistry";
import { EventBus } from "../eventBus";
import { createHttpHandlers } from "../httpServer";
import { createLifecycle } from "../lifecycle";
import { createMcpHandler } from "../mcp/mcpServer";
import { createRuntimeDeps, runRpc } from "../socketServer";
import {
  connectTestClient,
  startTestServer,
  type TestServer,
} from "./socketHarness";

const servers: TestServer[] = [];
const sockets: Socket[] = [];

afterEach(async () => {
  while (sockets.length > 0) sockets.pop()?.disconnect();
  while (servers.length > 0) await servers.pop()?.close();
});

const viewer = principalWith("viewer", ROLE_PRESETS.viewer);
const nobody = principalWith("nobody", []);

describe("authorize (#979)", () => {
  it("lets today's principals call every method and join every scope", () => {
    const basic = principalForAuthMode({ username: "admin" });
    expect(basic.id).toBe("basic:admin");
    for (const principal of [LOCAL_PRINCIPAL, basic]) {
      for (const method of Object.keys(METHODS)) {
        expect(canCallMethod(principal, method), method).toBe(true);
      }
      for (const scope of [
        "*",
        "registry",
        "config",
        "scenario-definitions",
        "file-reload",
        "CP-1",
      ]) {
        expect(canSubscribe(principal, scope), scope).toBe(true);
      }
    }
    expect(LOCAL_PRINCIPAL.permissions.size).toBe(CONTROL_PERMISSIONS.length);
  });

  it("refuses without a principal and for an unknown method", () => {
    expect(canCallMethod(null, "server.info")).toBe(false);
    expect(canSubscribe(undefined, "registry")).toBe(false);
    expect(canCallMethod(LOCAL_PRINCIPAL, "no.such.method")).toBe(false);
    expect(canCallMethod(LOCAL_PRINCIPAL, "toString")).toBe(false);
  });

  it("judges the methods added since the seam: blueprint import, snapshots", () => {
    const editor = principalWith("editor", ROLE_PRESETS.editor);
    expect(canCallMethod(viewer, "blueprint.import_oecs")).toBe(false);
    expect(canCallMethod(editor, "blueprint.import_oecs")).toBe(true);
    // A snapshot file can carry credentials: import needs secrets:manage,
    // export with them too, and a call without params is judged as if they
    // were asked for.
    expect(canCallMethod(viewer, "cp.snapshot.export", { cpId: "a" })).toBe(
      true,
    );
    for (const includeSecrets of [true, "true", 1]) {
      expect(
        canCallMethod(editor, "cp.snapshot.export", {
          cpId: "a",
          includeSecrets,
        }),
      ).toBe(false);
    }
    expect(
      canCallMethod(editor, "cp.snapshot.export", {
        cpId: "a",
        includeSecrets: false,
      }),
    ).toBe(true);
    expect(canCallMethod(editor, "cp.snapshot.export")).toBe(false);
    expect(canCallMethod(editor, "cp.snapshot.import", { cpId: "a" })).toBe(
      false,
    );
    const admin = principalWith("admin", ROLE_PRESETS.admin);
    expect(
      canCallMethod(admin, "cp.snapshot.export", {
        cpId: "a",
        includeSecrets: true,
      }),
    ).toBe(true);
    expect(canCallMethod(admin, "cp.snapshot.import", { cpId: "a" })).toBe(
      true,
    );
  });

  it("separates the wildcard room from per-CP reads", () => {
    expect(canSubscribe(viewer, "CP-1")).toBe(true);
    expect(canSubscribe(viewer, "*")).toBe(false);
    expect(canSubscribe(nobody, "CP-1")).toBe(false);
  });
});

describe("Socket.IO boundary (#979)", () => {
  it("keeps the default daemon fully usable, `*` included", async () => {
    const server = await serverWithCp();
    const socket = await connect(server);
    expect((await rpc(socket, { method: "cp.list" })).ok).toBe(true);
    const sub = await emit(socket, "events.subscribe", { scope: "*" });
    expect(sub.subscribed).toEqual(["*"]);
  });

  it("refuses a viewer's write and wildcard subscription", async () => {
    const server = await serverWithCp(viewer);
    const socket = await connect(server);

    expect((await rpc(socket, { method: "cp.list" })).ok).toBe(true);
    const create = await rpc(socket, {
      method: "cp.create",
      params: {
        cpId: "cp-new",
        wsUrl: "ws://example.test/ocpp",
        connectors: 1,
      },
    });
    expect(create.error?.code).toBe("unauthorized");
    expect(server.registry.has("cp-new")).toBe(false);

    const shutdown = await rpc(socket, { method: "server.shutdown" });
    expect(shutdown.error?.code).toBe("unauthorized");

    const wildcard = await emit(socket, "events.subscribe", { scope: "*" });
    expect(wildcard.error?.code ?? wildcard.code).toBe("unauthorized");
    // The rpc form of the same call goes through the same check.
    const viaRpc = await rpc(socket, {
      method: "events.subscribe",
      params: { scope: "*" },
    });
    expect(viaRpc.error?.code).toBe("unauthorized");

    const own = await emit(socket, "events.subscribe", { scope: "cp-alpha" });
    expect(own.subscribed).toEqual(["cp-alpha"]);
  });

  it("does not tell a principal without cp:read which cpIds exist", async () => {
    const server = await serverWithCp(nobody);
    const socket = await connect(server);
    const known = await emit(socket, "events.subscribe", { scope: "cp-alpha" });
    const unknown = await emit(socket, "events.subscribe", { scope: "cp-zzz" });
    expect(known.error?.code ?? known.code).toBe("unauthorized");
    expect(unknown.error?.code ?? unknown.code).toBe("unauthorized");
    // `server.info` needs only a principal.
    expect((await rpc(socket, { method: "server.info" })).ok).toBe(true);
  });
});

describe("MCP boundary (#979)", () => {
  it("authorizes every tool call through runRpc", async () => {
    const deps = runtimeDeps(viewer);
    expect(await runRpc(deps, { method: "cp.list" })).toEqual([]);
    await expect(runRpc(deps, { method: "state.reset" })).rejects.toMatchObject(
      { code: "unauthorized" },
    );
  });

  it("judges the caller before the parameters: no permission, no word about what is wrong in them", async () => {
    const deps = runtimeDeps(viewer);
    // A viewer calling a write with an undeclared key and an invalid value:
    // the answer is the refusal of the caller, never an invalid_params that
    // tells what the daemon would have accepted.
    for (const [method, params] of [
      ["cp.snapshot.import", { cpId: "", file: 7, bogus: true }],
      ["blueprint.import_oecs", { document: 1, bogus: true }],
      ["cp.delete", { cpId: "x", bogus: true }],
    ] as const) {
      await expect(
        runRpc(deps, { method, params } as never),
        method,
      ).rejects.toMatchObject({ code: "unauthorized" });
    }
  });

  it("refuses call_method end to end for a narrower principal", async () => {
    const handler = createMcpHandler(runtimeDeps(viewer));
    const response = await handler(
      new Request("http://localhost/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "call_method", arguments: { method: "logs.clear" } },
        }),
      }),
    );
    const text = await response.text();
    expect(text).toContain("unauthorized");
  });

  it("keeps the default MCP principal fully usable", async () => {
    const deps = runtimeDeps();
    expect(deps.principal).toBe(LOCAL_PRINCIPAL);
    expect(await runRpc(deps, { method: "state.reset" })).toBeDefined();
  });
});

describe("HTTP boundary (#979)", () => {
  function metricsHandlers(principal?: Principal) {
    const bus = new EventBus();
    const registry = new CPRegistry(bus, null);
    return createHttpHandlers({
      registry,
      bus,
      lifecycle: createLifecycle({ pidPath: null, registry }),
      metrics: { render: () => "# ok\n", exemptFromBasicAuth: false },
      ...(principal ? { principal } : {}),
    });
  }

  it("serves /metrics to today's principal and refuses a viewer", async () => {
    const ok = await metricsHandlers().fetch(
      new Request("http://localhost/metrics"),
      null as any,
    );
    expect(ok?.status).toBe(200);
    const refused = await metricsHandlers(viewer).fetch(
      new Request("http://localhost/metrics"),
      null as any,
    );
    expect(refused?.status).toBe(403);
  });
});

function runtimeDeps(principal?: Principal) {
  const bus = new EventBus();
  const registry = new CPRegistry(bus, null);
  return createRuntimeDeps({
    registry,
    bus,
    database: null,
    ...(principal ? { principal } : {}),
  });
}

async function serverWithCp(principal?: Principal): Promise<TestServer> {
  const server = await startTestServer(principal ? { principal } : {});
  servers.push(server);
  server.registry.create(
    {
      cpId: "cp-alpha",
      wsUrl: "ws://example.test/ocpp",
      connectors: 1,
      vendor: "TestVendor",
      model: "TestModel",
      basicAuth: null,
      ocppVersion: "OCPP-1.6J",
    },
    { seedDefault: false },
  );
  return server;
}

async function connect(server: TestServer): Promise<Socket> {
  const socket = await connectTestClient(server);
  sockets.push(socket);
  return socket;
}

function rpc(socket: Socket, request: unknown): Promise<any> {
  return socket.timeout(2_000).emitWithAck("rpc", request);
}

function emit(socket: Socket, event: string, request: unknown): Promise<any> {
  return socket.timeout(2_000).emitWithAck(event, request);
}
