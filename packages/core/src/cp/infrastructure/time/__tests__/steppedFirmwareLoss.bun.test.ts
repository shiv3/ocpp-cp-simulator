import { afterEach, describe, expect, it } from "bun:test";
import type { Server, ServerWebSocket } from "bun";
import { createChargePoint } from "../../charge-point/createChargePoint";
import { DefaultBootNotification } from "../../../domain/types/OcppTypes";
import { SIGNING_CERTIFICATE } from "../../../domain/security/__tests__/signingCertificateFixture";
import { createSteppedTime } from "../steppedTime";

// A lost connection during a firmware update on the stepped clock: the update
// goes on while offline and the present status is sent once after the
// reconnect (default.firmware, default.signedFirmware; 1.6 §4.5, §5.19).
const ORIGIN = Date.parse("2031-02-03T04:00:00Z");
const SEC = 1000;
const past = "2020-01-01T00:00:00.000Z";

type Frame = unknown[];
interface Csms {
  url: string;
  calls: Frame[];
  send(action: string, payload: unknown): void;
  drop(): void;
  stop(): void;
}

function startCsms(): Csms {
  const calls: Frame[] = [];
  let socket: ServerWebSocket<unknown> | null = null;
  let n = 0;
  const server: Server<unknown> = Bun.serve<unknown>({
    port: 0,
    fetch(req, srv) {
      const protocol = req.headers
        .get("sec-websocket-protocol")
        ?.split(",")[0]
        ?.trim();
      return srv.upgrade(req, {
        data: {},
        headers: protocol ? { "sec-websocket-protocol": protocol } : {},
      })
        ? undefined
        : new Response("upgrade required", { status: 426 });
    },
    websocket: {
      open(ws) {
        socket = ws;
      },
      message(ws, message) {
        const frame = JSON.parse(String(message)) as Frame;
        if (frame[0] !== 2) return;
        calls.push(frame);
        const now = new Date(ORIGIN).toISOString();
        const payload =
          frame[2] === "BootNotification"
            ? { status: "Accepted", currentTime: now, interval: 300 }
            : frame[2] === "Heartbeat"
              ? { currentTime: now }
              : {};
        ws.send(JSON.stringify([3, frame[1], payload]));
      },
    },
  });
  return {
    url: server.url.toString().replace(/^http/, "ws"),
    calls,
    send: (action, payload) =>
      socket?.send(JSON.stringify([2, `s${++n}`, action, payload])),
    drop: () => socket?.close(1006),
    stop: () => server.stop(true),
  };
}

const stops: Array<() => void> = [];
afterEach(() => {
  for (const f of stops.splice(0)) f();
});

const cases = [
  {
    name: "1.6 UpdateFirmware",
    version: "OCPP-1.6J",
    action: "UpdateFirmware",
    wire: "FirmwareStatusNotification",
    payload: { location: "http://fw.example/f.bin", retrieveDate: past },
    params: {},
  },
  {
    name: "1.6 SignedUpdateFirmware",
    version: "OCPP-1.6J",
    action: "SignedUpdateFirmware",
    wire: "SignedFirmwareStatusNotification",
    payload: {
      requestId: 3,
      firmware: {
        location: "http://fw.example/f.bin",
        retrieveDateTime: past,
        signingCertificate: SIGNING_CERTIFICATE,
        signature: "s",
      },
    },
    params: {},
  },
  {
    name: "2.0.1 UpdateFirmware",
    version: "OCPP-2.0.1",
    action: "UpdateFirmware",
    wire: "FirmwareStatusNotification",
    payload: {
      requestId: 3,
      firmware: {
        location: "https://fw.example/f.bin",
        retrieveDateTime: past,
      },
    },
    params: { train: true },
  },
] as const;

describe("a lost connection during a firmware update on the stepped clock", () => {
  for (const c of cases) {
    it(`${c.name}: goes on offline, one status after the reconnect`, async () => {
      const csms = startCsms();
      stops.push(csms.stop);
      const time = createSteppedTime({ start: ORIGIN });
      const cp = createChargePoint(
        "CP-FW",
        DefaultBootNotification,
        1,
        csms.url,
        null,
        { enabled: false, interval: 60, value: 1000 },
        null,
        {},
        [],
        c.version,
        { reconnect: { baseDelayMs: 60 * SEC, maxDelayMs: 60 * SEC } },
        undefined,
        undefined,
        undefined,
        undefined,
        { clock: time.clockFor("CP-FW"), seed: "t" },
      );
      cp.events.on("error", () => undefined);
      const off = time.attach(cp);
      stops.push(() => {
        off();
        cp.disconnect();
      });
      cp.engine.activateBehavior(
        c.action === "SignedUpdateFirmware"
          ? "default.signedFirmware"
          : "default.firmware",
        { kind: "code", behaviorId: "test" },
        { ...c.params, stepMs: 5 * SEC },
      );
      cp.connect();
      await time.settle();
      csms.send(c.action, c.payload);
      await time.advance({ by: 7 * SEC });
      const sent = (): string[] =>
        csms.calls
          .filter((f) => f[2] === c.wire)
          .map((f) => (f[3] as { status: string }).status);
      expect(sent()[0]).toBe("Downloading");
      const before = sent();
      csms.drop();
      await time.advance({ by: 40 * SEC });
      // Offline (the reconnect waits a minute): the update ran to its end
      // meanwhile and nothing was sent.
      expect(cp.isOnline()).toBe(false);
      expect(sent()).toEqual(before);
      await time.advance({ by: 30 * SEC });
      expect(cp.isOnline()).toBe(true);
      // The present status, once, not the burst of old ones.
      expect(sent().slice(before.length)).toEqual(["Installed"]);
    }, 30_000);
  }
});
