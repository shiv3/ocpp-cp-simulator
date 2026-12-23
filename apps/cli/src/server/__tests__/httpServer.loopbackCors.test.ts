/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect } from "vitest";
import { createHttpHandlers, type CorsPolicy } from "../httpServer";
import { CPRegistry } from "../CPRegistry";
import { EventBus } from "../eventBus";
import { createLifecycle } from "../lifecycle";
import { resolveCorsPolicy } from "../../cli/serverOptions";

// The default policy of a loopback bind without --cors-origin. A loopback
// daemon is out of reach of other machines, not of the pages open in the
// operator's browser: only origins on this machine may call it, and a Host
// that is a foreign DNS name (a rebound page) is refused.

const stubServer = null as any;

function makeHandlers(cors: CorsPolicy) {
  const bus = new EventBus();
  const registry = new CPRegistry(bus, null);
  const lifecycle = createLifecycle({ pidPath: null, registry });
  return createHttpHandlers({
    registry,
    bus,
    lifecycle,
    database: null,
    healthPath: "/v1/healthz",
    cors,
    mcp: {
      handler: async () => Response.json({ jsonrpc: "2.0", id: 1, result: {} }),
    },
  });
}

async function call(
  cors: CorsPolicy,
  init: { origin?: string; host?: string; method?: string; path?: string },
): Promise<Response> {
  const headers: Record<string, string> = {
    host: init.host ?? "127.0.0.1:9700",
    "content-type": "application/json",
  };
  if (init.origin) headers.origin = init.origin;
  const method = init.method ?? "POST";
  const req = new Request(`http://127.0.0.1:9700${init.path ?? "/mcp"}`, {
    method,
    headers,
    body: method === "POST" ? "{}" : undefined,
  });
  return (await Promise.resolve(
    makeHandlers(cors).fetch(req, stubServer),
  )) as Response;
}

const loopback: CorsPolicy = { kind: "loopback" };

describe("loopback CORS policy", () => {
  it("refuses a public page's origin before the request is dispatched", async () => {
    const res = await call(loopback, { origin: "https://example.com" });
    expect(res.status).toBe(403);
    expect(res.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("refuses a LAN page and an opaque (null) origin", async () => {
    expect(
      (await call(loopback, { origin: "http://192.168.1.20" })).status,
    ).toBe(403);
    expect((await call(loopback, { origin: "null" })).status).toBe(403);
  });

  it("refuses a preflight from a public page", async () => {
    const res = await call(loopback, {
      origin: "https://example.com",
      method: "OPTIONS",
    });
    expect(res.status).toBe(403);
  });

  it("refuses a rebound DNS name even without an Origin header", async () => {
    const res = await call(loopback, {
      host: "rebind.example:9700",
      method: "GET",
      path: "/v1/healthz",
    });
    expect(res.status).toBe(403);
    expect(await res.text()).toBe("host not allowed");
  });

  it("refuses a rebound page whose Origin equals its Host", async () => {
    const res = await call(loopback, {
      host: "rebind.example:9700",
      origin: "http://rebind.example:9700",
    });
    expect(res.status).toBe(403);
  });

  it.each([
    "http://127.0.0.1:9700",
    "http://localhost:5173",
    "http://[::1]:9701",
    "http://tauri.localhost",
    "tauri://localhost",
  ])("accepts the local origin %s and echoes it", async (origin) => {
    const res = await call(loopback, { origin });
    expect(res.status).toBe(200);
    expect(res.headers.get("access-control-allow-origin")).toBe(origin);
  });

  it("accepts callers without an Origin (CLI, curl, MCP clients)", async () => {
    expect((await call(loopback, {})).status).toBe(200);
    expect((await call(loopback, { host: "localhost:9700" })).status).toBe(200);
  });

  it("accepts a name the operator listed with --allowed-host", async () => {
    const policy: CorsPolicy = { kind: "loopback", allowedHosts: ["sim.test"] };
    const res = await call(policy, {
      host: "sim.test:9700",
      origin: "http://sim.test:9700",
    });
    expect(res.status).toBe(200);
  });

  it("leaves the explicit any policy open", async () => {
    const res = await call({ kind: "any" }, { origin: "https://example.com" });
    expect(res.status).toBe(200);
  });
});

describe("resolveCorsPolicy on a loopback bind", () => {
  const base = {
    corsOrigins: [] as string[],
    trustForwardedHeaders: false,
    trustedProxies: [] as string[],
    allowBehaviorCode: false,
    allowedHosts: [] as string[],
  };

  it.each(["127.0.0.1", "localhost", "::1"])(
    "picks the loopback policy for %s, not open CORS",
    (httpHost) => {
      expect(resolveCorsPolicy({ ...base, httpHost } as any)).toEqual({
        kind: "loopback",
        allowedHosts: [],
      });
    },
  );

  it("carries --allowed-host names into the policy", () => {
    expect(
      resolveCorsPolicy({
        ...base,
        httpHost: "127.0.0.1",
        allowedHosts: ["sim.test"],
      } as any),
    ).toEqual({ kind: "loopback", allowedHosts: ["sim.test"] });
  });

  it("checks the forwarded origin behind a same-host reverse proxy", () => {
    expect(
      resolveCorsPolicy({
        ...base,
        httpHost: "127.0.0.1",
        trustForwardedHeaders: true,
      } as any),
    ).toEqual({ kind: "same-origin", trustForwardedHeaders: true });
  });

  it('keeps `--cors-origin "*"` as the explicit way back to open CORS', () => {
    expect(
      resolveCorsPolicy({
        ...base,
        httpHost: "127.0.0.1",
        corsOrigins: ["*"],
      } as any),
    ).toEqual({ kind: "any" });
  });
});
