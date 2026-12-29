import { afterEach, describe, expect, it } from "bun:test";

import { Logger } from "../../../shared/Logger";
import { LOOPBACK, tcpPort } from "../../../../test/bunServe";
import { OCPPWebSocket } from "../OCPPWebSocket";

/**
 * The close frame a CSMS receives when the operator disconnects a charge
 * point (#1038). `OCPPWebSocket.disconnect()` closes the socket without a
 * code. Bun 1.5 changed what a codeless `close()` reports on both ends (1005
 * instead of 1000), so this pins what actually crosses the wire: the code
 * and reason the server's close handler sees.
 */

interface Seen {
  code: number;
  reason: string;
}

const servers: Array<{ stop(force?: boolean): void }> = [];
const sockets: OCPPWebSocket[] = [];

afterEach(() => {
  for (const socket of sockets.splice(0)) socket.dispose();
  for (const server of servers.splice(0)) server.stop(true);
});

async function waitFor(predicate: () => boolean, timeoutMs = 6000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await Bun.sleep(20);
  }
  return predicate();
}

describe("operator disconnect: the close the CSMS sees", () => {
  it("reaches the server as a close the CSMS can read, and the station finishes closing", async () => {
    let opened = false;
    let seen: Seen | undefined;
    const server = Bun.serve({
      port: 0,
      hostname: LOOPBACK,
      fetch(req, srv) {
        const ok = srv.upgrade(req, {
          headers: { "Sec-WebSocket-Protocol": "ocpp1.6" },
        });
        return ok ? undefined : new Response("no", { status: 400 });
      },
      websocket: {
        open() {
          opened = true;
        },
        message() {},
        close(_ws, code, reason) {
          seen = { code, reason };
        },
      },
    });
    servers.push(server);

    const socket = new OCPPWebSocket(
      `ws://127.0.0.1:${tcpPort(server)}/ocpp/`,
      "CP001",
      new Logger(),
      null,
    );
    sockets.push(socket);
    let stationClosed = false;
    socket.connect(undefined, () => {
      stationClosed = true;
    });
    expect(await waitFor(() => opened)).toBe(true);

    socket.disconnect();

    expect(await waitFor(() => seen !== undefined)).toBe(true);
    // 1000 normal closure is what every Bun before 1.5 sent. A change here is
    // a wire change for every CSMS: do not edit the expectation to follow it.
    expect(seen).toEqual({ code: 1000, reason: "" });
    expect(await waitFor(() => stationClosed, 2000)).toBe(true);
  });
});
