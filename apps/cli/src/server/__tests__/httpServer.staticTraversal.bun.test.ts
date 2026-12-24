/* eslint-disable @typescript-eslint/no-explicit-any */
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { createHttpHandlers } from "../httpServer";
import { CPRegistry } from "../CPRegistry";
import { EventBus } from "../eventBus";
import { createLifecycle } from "../lifecycle";

// Doc comment of serveStatic in httpServer.ts: "Reject traversal attempts";
// requests with no file extension fall back to index.html (SPA); "Asset
// requests for missing files should honestly 404 so the browser doesn't render
// HTML for a JS bundle". Cache headers are covered by
// httpServer.staticCache.bun.test.ts; this file pins the refusals.

let root: string;
let staticDir: string;

function handlers(): ReturnType<typeof createHttpHandlers> {
  const bus = new EventBus();
  const registry = new CPRegistry(bus, null);
  const lifecycle = createLifecycle({ pidPath: null, registry });
  return createHttpHandlers({
    registry,
    bus,
    lifecycle,
    database: null,
    healthPath: "/v1/healthz",
    cors: { kind: "any" },
    staticDir,
  });
}

async function get(pathAndQuery: string): Promise<Response> {
  return (await Promise.resolve(
    handlers().fetch(
      new Request(`http://127.0.0.1:9700${pathAndQuery}`),
      null as any,
    ),
  )) as Response;
}

beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "ocpp-static-trav-"));
  staticDir = path.join(root, "public");
  fs.mkdirSync(path.join(staticDir, "assets"), { recursive: true });
  fs.writeFileSync(path.join(staticDir, "index.html"), "SPA-SHELL");
  fs.writeFileSync(path.join(staticDir, "assets", "app-abc.js"), "bundle");
  fs.writeFileSync(path.join(root, "secret.txt"), "TOP-SECRET");
});

afterAll(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe("serveStatic traversal and 404 rules", () => {
  it("refuses an encoded ../ that would reach a file above the static root", async () => {
    for (const p of [
      "/..%2fsecret.txt",
      "/assets/..%2f..%2fsecret.txt",
      "/%2e%2e%2fsecret.txt",
    ]) {
      const res = await get(p);
      expect(res.status).toBe(404);
      expect(await res.text()).not.toContain("TOP-SECRET");
    }
  });

  it("answers 404, not index.html, for a missing asset with an extension", async () => {
    for (const p of ["/missing.js", "/assets/gone-123.css", "/a/b/x.png"]) {
      const res = await get(p);
      expect(res.status).toBe(404);
      expect(await res.text()).not.toContain("SPA-SHELL");
    }
  });

  it("falls back to index.html for an extensionless path", async () => {
    for (const p of ["/settings", "/charge-points/cp-1"]) {
      const res = await get(p);
      expect(res.status).toBe(200);
      expect(await res.text()).toBe("SPA-SHELL");
    }
  });

  it("serves a real asset file as itself", async () => {
    const res = await get("/assets/app-abc.js");
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("bundle");
  });
});
