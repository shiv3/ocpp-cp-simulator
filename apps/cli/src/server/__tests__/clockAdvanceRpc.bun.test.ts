import { afterEach, describe, expect, it } from "bun:test";
import { CPRegistry } from "../CPRegistry";
import { EventBus } from "../eventBus";
import { createRuntimeDeps, runRpc } from "../socketServer";
import { setProcessTimeScale, setProcessSteppedTime } from "../../timeScale";

const ORIGIN = Date.parse("2031-02-03T04:00:00Z");

function setup() {
  const bus = new EventBus();
  const registry = new CPRegistry(bus, null);
  return { registry, deps: createRuntimeDeps({ registry, bus }) };
}

async function code(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (err) {
    return (err as { code: string }).code;
  }
  return "no error";
}

/** A CSMS that answers every CALL at once. */
function csms() {
  const server = Bun.serve({
    port: 0,
    fetch(req, srv) {
      const protocol = req.headers
        .get("sec-websocket-protocol")
        ?.split(",")[0]
        ?.trim();
      return srv.upgrade(req, {
        headers: protocol ? { "sec-websocket-protocol": protocol } : {},
      })
        ? undefined
        : new Response("upgrade required", { status: 426 });
    },
    websocket: {
      message(ws, message) {
        const frame = JSON.parse(String(message)) as unknown[];
        if (frame[0] !== 2) return;
        const payload =
          frame[2] === "BootNotification"
            ? {
                status: "Accepted",
                currentTime: new Date(ORIGIN).toISOString(),
                interval: 300,
              }
            : frame[2] === "Heartbeat"
              ? { currentTime: new Date(ORIGIN).toISOString() }
              : {};
        ws.send(JSON.stringify([3, frame[1], payload]));
      },
    },
  });
  return {
    url: server.url.toString().replace(/^http/, "ws"),
    stop: () => server.stop(true),
  };
}

afterEach(() => setProcessTimeScale(1));

describe("clock.advance / clock.settle", () => {
  it("are refused on a daemon whose clock is not stepped", async () => {
    const { deps } = setup();
    expect(
      await code(runRpc(deps, { method: "clock.advance", params: { by: 1 } })),
    ).toBe("invalid_params");
    expect(
      await code(runRpc(deps, { method: "clock.settle", params: {} })),
    ).toBe("invalid_params");
  });

  it("report a stepped clock, refuse clock.set, and move time only on advance", async () => {
    setProcessSteppedTime(ORIGIN);
    const { deps } = setup();
    const info = (await runRpc(deps, { method: "clock.get", params: {} })) as {
      kind: string;
      now: string;
      nextDueAt: string | null;
    };
    expect(info).toMatchObject({
      kind: "stepped",
      now: "2031-02-03T04:00:00.000Z",
      nextDueAt: null,
    });
    expect(
      await code(runRpc(deps, { method: "clock.set", params: { scale: 2 } })),
    ).toBe("invalid_params");
    const moved = (await runRpc(deps, {
      method: "clock.advance",
      params: { by: 5_000 },
    })) as { now: string; settled: boolean };
    expect(moved).toMatchObject({
      now: "2031-02-03T04:00:05.000Z",
      settled: true,
    });
    // The target is before the clock's time.
    expect(
      await code(
        runRpc(deps, {
          method: "clock.advance",
          params: { to: "2031-02-03T04:00:01Z" },
        }),
      ),
    ).toBe("invalid_params");
    expect(
      await code(runRpc(deps, { method: "clock.advance", params: {} })),
    ).toBe("invalid_params");
  });

  it("moves a station that boots and heartbeats on the stepped clock", async () => {
    setProcessSteppedTime(ORIGIN);
    const server = csms();
    const { registry, deps } = setup();
    try {
      registry.create(
        {
          cpId: "STEP-1",
          wsUrl: server.url,
          connectors: 1,
          vendor: "V",
          model: "M",
          basicAuth: null,
        },
        { seedDefault: false },
      );
      await runRpc(deps, { method: "connect", cpId: "STEP-1", params: {} });
      const first = (await runRpc(deps, {
        method: "clock.settle",
        params: {},
      })) as { now: string; settled: boolean; sent: number; nextDueAt: string };
      expect(first.settled).toBe(true);
      expect(first.now).toBe("2031-02-03T04:00:00.000Z");
      expect(first.sent).toBeGreaterThan(0);
      const later = (await runRpc(deps, {
        method: "clock.advance",
        params: { by: 3_600_000 },
      })) as { now: string; settled: boolean; fired: number; sent: number };
      expect(later).toMatchObject({
        now: "2031-02-03T05:00:00.000Z",
        settled: true,
      });
      expect(later.fired).toBeGreaterThan(0);
      expect(later.sent).toBeGreaterThanOrEqual(12);
    } finally {
      registry.shutdownAll();
      server.stop();
    }
  }, 30_000);
});
