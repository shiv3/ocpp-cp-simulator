/* eslint-disable @typescript-eslint/no-explicit-any -- ack payloads are loosely typed in tests */
// Users of `--web-console-basic-auth-users-file`: each acts with its own role,
// over Socket.IO (both ways to authenticate), MCP and /metrics, side by side.
import { afterEach, describe, expect, it } from "bun:test";
import { startServer, type RunningServer } from "../startServer";
import { connectTestClient } from "./socketHarness";

const OPS = { username: "ops", password: "secret" };
const GUEST = { username: "guest", password: "look", role: "viewer" } as const;

const CREATE = {
  cpId: "cp-users",
  wsUrl: "ws://127.0.0.1:9/ocpp",
  connectors: 1,
  vendor: "TestVendor",
  model: "TestModel",
};

const basic = (user: { username: string; password: string }) => ({
  authorization: `Basic ${btoa(`${user.username}:${user.password}`)}`,
});

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function start(): Promise<string> {
  const running: RunningServer = await startServer({
    httpHost: "127.0.0.1",
    httpPort: 0,
    pidPath: null,
    bootstrap: null,
    soapPath: "/ocpp/soap",
    autoConnect: false,
    startupScenario: null,
    cors: { kind: "any" },
    staticDir: null,
    webConsolePort: null,
    healthPath: "/v1/healthz",
    insecureTlsKeyPerms: false,
    stateDb: null,
    metrics: true,
    webConsoleBasicAuth: { ...OPS, others: [GUEST] },
  });
  cleanups.push(() => running.stop());
  return `http://127.0.0.1:${running.httpPort}`;
}

async function socketRpc(url: string, options: object) {
  const socket = await connectTestClient(url, options as never);
  cleanups.push(() => socket.disconnect());
  return (method: string, params: unknown = {}): Promise<any> =>
    socket.timeout(2_000).emitWithAck("rpc", { method, params });
}

async function mcp(url: string, headers: object, method: string, params = {}) {
  const res = await fetch(`${url}/mcp`, {
    method: "POST",
    headers: {
      ...headers,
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

describe("daemon --web-console-basic-auth-users-file", () => {
  it("gives each user its own role over Socket.IO", async () => {
    const url = await start();
    const ops = await socketRpc(url, {
      auth: { user: OPS.username, pass: OPS.password },
    });
    const byPayload = await socketRpc(url, {
      auth: { user: GUEST.username, pass: GUEST.password },
    });
    const byHeader = await socketRpc(url, { extraHeaders: basic(GUEST) });
    for (const guest of [byPayload, byHeader]) {
      expect((await guest("cp.list")).ok).toBe(true);
      expect((await guest("cp.create", CREATE)).error?.code).toBe(
        "unauthorized",
      );
    }
    expect((await ops("cp.create", CREATE)).ok).toBe(true);
  });

  it("gives each user its own role over MCP and /metrics, in any order", async () => {
    const url = await start();
    const guest = basic(GUEST);
    const ops = basic(OPS);
    expect(await mcp(url, guest, "cp.create", CREATE)).toContain(
      "unauthorized",
    );
    expect(await mcp(url, ops, "cp.create", CREATE)).not.toContain(
      "unauthorized",
    );
    expect(await mcp(url, guest, "cp.list")).toContain("cp-users");
    expect(await mcp(url, guest, "cp.delete", { cpId: "cp-users" })).toContain(
      "unauthorized",
    );
    expect((await fetch(`${url}/metrics`, { headers: guest })).status).toBe(
      403,
    );
    expect((await fetch(`${url}/metrics`, { headers: ops })).status).toBe(200);
  });

  it("lets nobody in with one user's name and another's password", async () => {
    const url = await start();
    const mixed = { username: OPS.username, password: GUEST.password };
    expect(
      (await fetch(`${url}/metrics`, { headers: basic(mixed) })).status,
    ).toBe(401);
    await expect(
      socketRpc(url, { auth: { user: mixed.username, pass: mixed.password } }),
    ).rejects.toThrow();
  });
});
