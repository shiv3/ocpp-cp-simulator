import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { realClock } from "@ocpp-cp-simulator/core/cp/shared/clock";
import { CPRegistry } from "../CPRegistry";
import { EventBus } from "../eventBus";
import { createRuntimeDeps, runRpc } from "../socketServer";
import { setProcessTimeScale } from "../../timeScale";

/** `clock.get` / `clock.set` and `server.info.clock` over the public RPC. */
function setup() {
  const bus = new EventBus();
  const registry = new CPRegistry(bus, null);
  return createRuntimeDeps({ registry, bus });
}

async function code(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (err) {
    return (err as { code: string }).code;
  }
  return "no error";
}

afterEach(() => setProcessTimeScale(1));

describe("clock.get / clock.set", () => {
  it("reports the platform clock on a daemon without --time-scale, and refuses to move it", async () => {
    const deps = setup();
    const info = (await runRpc(deps, { method: "clock.get", params: {} })) as {
      kind: string;
      scale: number;
    };
    expect(info).toMatchObject({ kind: "real", scale: 1 });
    expect(
      await code(runRpc(deps, { method: "clock.set", params: { scale: 5 } })),
    ).toBe("invalid_params");
  });

  it("reads a scaled clock started at an origin, and server.info carries it", async () => {
    setProcessTimeScale(240, Date.parse("2031-02-03T04:05:06Z"));
    const deps = setup();
    const info = (await runRpc(deps, { method: "clock.get", params: {} })) as {
      kind: string;
      scale: number;
      origin: string;
      now: string;
    };
    expect(info).toMatchObject({
      kind: "scaled",
      scale: 240,
      origin: "2031-02-03T04:05:06.000Z",
    });
    expect(Date.parse(info.now)).toBeGreaterThanOrEqual(
      Date.parse("2031-02-03T04:05:06Z"),
    );
    const server = (await runRpc(deps, {
      method: "server.info",
      params: {},
    })) as { clock?: { kind: string; scale: number } };
    expect(server.clock).toMatchObject({ kind: "scaled", scale: 240 });
  });

  it("reports the origin the clock was built with, however much wall time passes before it is read", async () => {
    // One wall millisecond per read of the platform clock: at x10000 any read
    // of the scaled clock after it is built is ten seconds off.
    let wall = Date.parse("2026-12-26T00:00:00Z");
    const spy = spyOn(realClock, "now").mockImplementation(() => wall++);
    try {
      setProcessTimeScale(10_000, Date.parse("2031-02-03T04:05:06Z"));
      const given = (await runRpc(setup(), {
        method: "clock.get",
        params: {},
      })) as { origin: string };
      expect(given.origin).toBe("2031-02-03T04:05:06.000Z");

      setProcessTimeScale(10_000);
      const unset = (await runRpc(setup(), {
        method: "clock.get",
        params: {},
      })) as { origin: string };
      // The wall time of the build, not a reading taken later.
      expect(Date.parse(unset.origin)).toBeLessThan(
        Date.parse("2026-12-26T00:00:00Z") + 5,
      );
    } finally {
      spy.mockRestore();
    }
  });

  it("moves the shared clock: a new scale, then a jump", async () => {
    setProcessTimeScale(10, Date.parse("2031-02-03T04:05:06Z"));
    const deps = setup();
    const paced = (await runRpc(deps, {
      method: "clock.set",
      params: { scale: 100 },
    })) as { scale: number };
    expect(paced.scale).toBe(100);

    const jumped = (await runRpc(deps, {
      method: "clock.set",
      params: { now: "2032-01-01T00:00:00Z" },
    })) as { now: string };
    const drift =
      Date.parse(jumped.now) - Date.parse("2032-01-01T00:00:00.000Z");
    expect(drift).toBeGreaterThanOrEqual(0);
    expect(drift).toBeLessThan(5_000);
    const read = (await runRpc(deps, {
      method: "clock.get",
      params: {},
    })) as { now: string; scale: number };
    expect(read.scale).toBe(100);
    expect(Date.parse(read.now)).toBeGreaterThanOrEqual(
      Date.parse("2032-01-01T00:00:00Z"),
    );
  });

  it("refuses an empty change and a scale out of range", async () => {
    setProcessTimeScale(10);
    const deps = setup();
    expect(await code(runRpc(deps, { method: "clock.set", params: {} }))).toBe(
      "invalid_params",
    );
    expect(
      await code(runRpc(deps, { method: "clock.set", params: { scale: 0 } })),
    ).toBe("invalid_params");
    expect(
      await code(
        runRpc(deps, { method: "clock.set", params: { scale: 10_001 } }),
      ),
    ).toBe("invalid_params");
  });
});
