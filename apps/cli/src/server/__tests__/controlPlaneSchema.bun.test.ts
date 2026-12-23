/* eslint-disable @typescript-eslint/no-explicit-any -- ack payloads are loosely typed in tests */
// #111 / #1162: the exported JSON Schema describes what a real daemon sends
// and accepts. A harness in another language validates against the file, so
// this drives the daemon over Socket.IO and checks every request, answer and
// push of a short session against it with a general-purpose validator.
import { afterEach, describe, expect, it } from "bun:test";
import Ajv from "ajv";
import { readFileSync } from "node:fs";
import type { Socket } from "socket.io-client";

import { CONTROL_PLANE_CONTRACT_VERSION } from "@ocpp-cp-simulator/contracts/contractVersion";
import {
  connectTestClient,
  startTestServer,
  type TestServer,
} from "./socketHarness";

const servers: TestServer[] = [];
afterEach(async () => {
  while (servers.length > 0) await servers.pop()?.close();
});

const schema = JSON.parse(
  readFileSync(
    new URL(
      "../../../../../packages/contracts/schema/control-plane.schema.json",
      import.meta.url,
    ),
    "utf8",
  ),
);
const ajv = new Ajv({ strict: false, allErrors: true, validateFormats: false });
ajv.addSchema(schema as object, "cp");
const methodRefs = new Map(
  (schema as any)["x-methods"].map((m: any) => [m.method, m]),
);

function validator(ref: string) {
  const fn = ajv.getSchema(`cp${ref}`);
  if (!fn) throw new Error(`no schema at ${ref}`);
  return fn;
}

function expectValid(ref: string, value: unknown): void {
  const validate = validator(ref);
  const ok = validate(value);
  expect(ok ? null : { ref, errors: validate.errors }).toBeNull();
}

async function call(
  socket: Socket,
  method: string,
  params: unknown = {},
  cpId?: string,
): Promise<any> {
  const entry: any = methodRefs.get(method);
  expect(entry, method).toBeDefined();
  expectValid(entry.params.$ref, params);
  const request = { method, params, ...(cpId ? { cpId } : {}) };
  expectValid("#/definitions/rpc.request", request);
  const ack = await socket.timeout(2_000).emitWithAck("rpc", request);
  expectValid("#/definitions/rpc.ack", ack);
  expect(ack.ok, `${method}: ${JSON.stringify(ack.error)}`).toBe(true);
  expectValid(entry.result.$ref, ack.result);
  return ack.result;
}

describe("control-plane schema against a live daemon (#111)", () => {
  it("validates requests, answers and pushes of a session", async () => {
    const server = await startTestServer();
    servers.push(server);
    const socket = await connectTestClient(server);
    const pushes: unknown[] = [];
    socket.on("event", (envelope) => pushes.push(envelope));
    try {
      const info = await call(socket, "server.info");
      expect(info.contractVersion).toBe(CONTROL_PLANE_CONTRACT_VERSION);

      const sub = await socket
        .timeout(2_000)
        .emitWithAck("events.subscribe", { scope: "*" });
      expectValid((methodRefs.get("events.subscribe") as any).result.$ref, sub);

      await call(socket, "cp.create", {
        cpId: "cp-schema",
        wsUrl: "ws://127.0.0.1:9/ocpp",
        connectors: 2,
        vendor: "TestVendor",
        model: "TestModel",
        ocppVersion: "OCPP-1.6J",
      });
      await call(socket, "cp.list");
      await call(socket, "status", {}, "cp-schema");
      await call(socket, "config.get");
      await call(socket, "blueprint.list");
      await call(socket, "scenario.templates");
      await call(socket, "cp.delete", { cpId: "cp-schema" });

      await waitFor(() => pushes.length > 0);
      for (const envelope of pushes) {
        expectValid("#/definitions/event.envelope", envelope);
      }
    } finally {
      socket.disconnect();
    }
  });

  it("rejects what the daemon would reject", () => {
    const create = (methodRefs.get("cp.create") as any).params.$ref;
    expect(validator(create)({ cpId: "x" })).toBe(false);
    expect(validator("#/definitions/rpc.request")({ params: {} })).toBe(false);
  });
});

async function waitFor(predicate: () => boolean, timeoutMs = 2_000) {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error("timed out");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}
