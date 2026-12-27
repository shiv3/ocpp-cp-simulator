import { afterEach, describe, expect, it } from "vitest";
import type { Socket } from "socket.io-client";
import { RemoteChargePointService } from "@ocpp-cp-simulator/client/remote/RemoteChargePointService";
import { startTestServer, type TestServer } from "./socketHarness";

// The console's client against a real daemon. A request made between the
// opening of the transport and the answer to the namespace request must not ask
// for the namespace again: the server ends such a session, and as the console
// makes requests at every reconnect, it never got out of that again.

let server: TestServer | null = null;
let service: RemoteChargePointService | null = null;
afterEach(async () => {
  service?.dispose();
  service = null;
  await server?.close();
  server = null;
});

const until = async (what: () => boolean, ms = 10_000) => {
  const end = Date.now() + ms;
  while (!what() && Date.now() < end) await Bun.sleep(10);
  return what();
};

function watched(url: string) {
  service = new RemoteChargePointService(url);
  const socket = (service as unknown as { socket: Socket }).socket;
  const seen = { connects: 0, disconnects: 0 };
  socket.on("connect", () => seen.connects++);
  socket.on("disconnect", () => seen.disconnects++);
  return { service, socket, seen };
}

describe("the console's connection", () => {
  it("survives a request made before the first connection is complete", async () => {
    server = await startTestServer();
    const { service, socket, seen } = watched(server.url);
    let answered = 0;
    socket.io.on("open", () => {
      void service.listChargePoints().then(
        () => answered++,
        () => {},
      );
    });
    expect(await until(() => answered > 0)).toBe(true);
    expect(seen).toEqual({ connects: 1, disconnects: 0 });
  });

  it("reconnects once after a lost connection and follows the registry again", async () => {
    server = await startTestServer();
    const { service, socket, seen } = watched(server.url);
    const ids = new Set<string>();
    let snapshots = 0;
    service.subscribeRegistry((event) => {
      if (event.type === "snapshot") {
        snapshots++;
        for (const cp of event.cps) ids.add(cp.id);
      } else if (event.cp) ids.add(event.cp.id);
    });
    expect(await until(() => snapshots === 1)).toBe(true);

    const states: string[] = [];
    service.onConnectionChange((state) => {
      if (state === "connected") {
        states.push(socket.connected ? "connected" : "connected too early");
      }
    });
    states.length = 0;
    socket.io.engine.close();
    expect(await until(() => snapshots === 2)).toBe(true);
    await service.createChargePoint({
      cpId: "AFTER",
      wsUrl: "ws://127.0.0.1:9/never",
      connectors: 1,
    } as never);
    expect(await until(() => ids.has("AFTER"))).toBe(true);
    expect(seen).toEqual({ connects: 2, disconnects: 1 });
    expect(states).toEqual(["connected"]);
  });
});
