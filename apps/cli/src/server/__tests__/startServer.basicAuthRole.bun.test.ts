/* eslint-disable @typescript-eslint/no-explicit-any -- ack payloads are loosely typed in tests */
// #979: a daemon started with `--web-console-basic-auth-role viewer` lets the
// shared credential read but not change anything, over Socket.IO and MCP
// alike; without the flag the credential keeps every permission.
import { afterEach, describe, expect, it } from "bun:test";

import { startServer, type RunningServer } from "../startServer";
import { connectTestClient } from "./socketHarness";

const CREDS = { username: "ops", password: "secret" };

const BASE_OPTIONS = {
  httpHost: "127.0.0.1",
  pidPath: null,
  bootstrap: null,
  soapPath: "/ocpp/soap",
  autoConnect: false,
  startupScenario: null,
  cors: { kind: "any" } as const,
  staticDir: null,
  webConsolePort: null,
  healthPath: "/v1/healthz",
  insecureTlsKeyPerms: false,
  stateDb: null,
};

const CREATE = {
  cpId: "cp-role",
  wsUrl: "ws://127.0.0.1:9/ocpp",
  connectors: 1,
  vendor: "TestVendor",
  model: "TestModel",
};

async function callMcp(port: number, method: string, params: unknown) {
  const res = await fetch(`http://127.0.0.1:${port}/mcp`, {
    method: "POST",
    headers: {
      authorization: `Basic ${btoa(`${CREDS.username}:${CREDS.password}`)}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "call_method", arguments: { method, params } },
    }),
  });
  return res.text();
}

describe("daemon --web-console-basic-auth-role (#979)", () => {
  const cleanups: Array<() => unknown> = [];
  afterEach(async () => {
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  });

  async function start(role?: "viewer") {
    const running: RunningServer = await startServer({
      ...BASE_OPTIONS,
      httpPort: 0,
      webConsoleBasicAuth: role ? { ...CREDS, role } : CREDS,
    });
    cleanups.push(() => running.stop());
    const socket = await connectTestClient(
      `http://127.0.0.1:${running.httpPort}`,
      { auth: { user: CREDS.username, pass: CREDS.password } },
    );
    cleanups.push(() => socket.disconnect());
    const rpc = (method: string, params: unknown = {}): Promise<any> =>
      socket.timeout(2_000).emitWithAck("rpc", { method, params });
    return { running, socket, rpc };
  }

  it("lets a viewer read and refuses every change", async () => {
    const { running, socket, rpc } = await start("viewer");
    expect((await rpc("cp.list")).ok).toBe(true);
    expect((await rpc("server.info")).ok).toBe(true);
    expect((await rpc("cp.create", CREATE)).error?.code).toBe("unauthorized");
    expect((await rpc("state.reset")).error?.code).toBe("unauthorized");
    const wildcard: any = await socket
      .timeout(2_000)
      .emitWithAck("events.subscribe", { scope: "*" });
    expect(wildcard.error?.code ?? wildcard.code).toBe("unauthorized");
    const registry: any = await socket
      .timeout(2_000)
      .emitWithAck("events.subscribe", { scope: "registry" });
    expect(registry.subscribed).toEqual(["registry"]);

    expect(await callMcp(running.httpPort!, "cp.create", CREATE)).toContain(
      "unauthorized",
    );
    expect(await callMcp(running.httpPort!, "cp.list", {})).not.toContain(
      "unauthorized",
    );
  });

  it("keeps every permission without the flag", async () => {
    const { running, rpc } = await start();
    expect((await rpc("cp.create", CREATE)).ok).toBe(true);
    expect(
      await callMcp(running.httpPort!, "cp.delete", { cpId: "cp-role" }),
    ).not.toContain("unauthorized");
  });
});
