// Runs one case (cases.ts) on one engine (engine.ts) and records everything a
// CSMS or a listener can see, so that two engines, or one engine under two
// ways of moving time, can be compared entry by entry. Frames are recorded as
// the raw text on the wire: ids, timestamps and key order included. Runs under
// Bun only (the fake CSMS).
import type { ChargePoint } from "../../cp/domain/charge-point/ChargePoint";
import type { SimClock, TimerHandle } from "../../cp/shared/clock";
import { FakeCsms } from "../goldenWire/FakeCsms";
import { OCPP_VERSION_STRING } from "../goldenWire/rig";
import type { Action, EquivalenceCase } from "./cases";
import type { Engine } from "./engine";

/** Every run starts here (a round second, away from a day boundary). */
export const START = Date.UTC(2030, 0, 1, 6, 0, 0);

/** How a run moves time. The case itself is the same under each of them. */
export type Pace =
  /** The stepped clock, moved by `stepMs` at a time. */
  | { readonly kind: "stepped"; readonly stepMs: number }
  /** A scaled clock over a stepped one. A power of two keeps every instant
   *  exact, so its record equals the stepped one. */
  | { readonly kind: "scaled"; readonly scale: number }
  /** Timers fire a few milliseconds late, as on the platform clock; how late
   *  depends on the due instant only, so two engines see the same delays. */
  | { readonly kind: "late"; readonly maxLateMs: number };

/** What the run listens to. A listener can change what an engine has to do,
 *  so both are worth a comparison. */
export type Listening =
  /** Frames, and the events that are not about a register. */
  | "session"
  /** Every public event, each register and SoC change among them. */
  | "everything";

export interface RunOptions {
  readonly pace: Pace;
  readonly listening: Listening;
}

const SESSION_EVENTS = [
  "statusChange",
  "connected",
  "disconnected",
  "connectorStatusChange",
  "connectorAvailabilityChange",
  "connectorTransactionChange",
  "transactionStarted",
  "transactionStopped",
  "chargingProfileApplied",
  "chargingProfilesCleared",
  "powerLost",
  "powerRestored",
] as const;
const REGISTER_EVENTS = [
  "connectorMeterValueChange",
  "connectorSocChange",
] as const;

/** Timers of `base` that fire late by an amount drawn from the due instant. */
class LateClock implements SimClock {
  constructor(
    private readonly base: SimClock,
    private readonly maxLateMs: number,
  ) {}
  now(): number {
    return this.base.now();
  }
  setTimeout(fn: () => void, ms: number): TimerHandle {
    if (!(ms > 0)) return this.base.setTimeout(fn, ms);
    return this.base.setTimeout(fn, ms + this.lateness(this.now() + ms));
  }
  clearTimeout(handle: TimerHandle): void {
    this.base.clearTimeout(handle);
  }
  setInterval(fn: () => void, ms: number): TimerHandle {
    const interval: { link: TimerHandle | null } = { link: null };
    const arm = (): void => {
      interval.link = this.setTimeout(() => {
        arm();
        fn();
      }, ms);
    };
    arm();
    return interval as unknown as TimerHandle;
  }
  clearInterval(handle: TimerHandle): void {
    const { link } = handle as unknown as { link: TimerHandle | null };
    if (link !== null) this.base.clearTimeout(link);
  }
  private lateness(due: number): number {
    const h = Math.imul((due % 0x7fffffff) | 0, 0x9e3779b1) >>> 0;
    return ((h ^ (h >>> 15)) >>> 0) % (this.maxLateMs + 1);
  }
}

function paceOf(engine: Engine, pace: Pace, base: SimClock): SimClock {
  if (pace.kind === "scaled") return new engine.ScaledClock(pace.scale, base);
  if (pace.kind === "late") return new LateClock(base, pace.maxLateMs);
  return base;
}

/** What a reader of the station's state gets at one instant. */
function look(cp: ChargePoint): unknown {
  return [...cp.connectors].map(([id, c]) => ({
    id,
    status: c.status,
    point: c.operatingPoint(),
    meterWh: c.meterValue,
    exportWh: c.exportRegisterWh,
    soc: c.soc,
    vehicle: c.vehicleSnapshot(),
    runtime: c.snapshotRuntime(),
  }));
}

/**
 * The record of a run: one line per frame, event, look and refused action, as
 * `<ms since the start> <what> <text>`.
 */
export async function runCase(
  engine: Engine,
  test: EquivalenceCase,
  options: RunOptions,
): Promise<string[]> {
  const record: string[] = [];
  const csms = new FakeCsms({ version: test.version, memory: true });
  const time = engine.createSteppedTime({ start: START });
  const clock = paceOf(engine, options.pace, time.clockFor("CP-EQ"));
  const note = (what: string, value: unknown): void => {
    const text = typeof value === "string" ? value : JSON.stringify(value);
    record.push(`${clock.now() - START} ${what} ${text ?? ""}`);
  };
  const cp = engine.createChargePoint(
    "CP-EQ",
    { chargePointVendor: "Example", chargePointModel: "Equivalence" },
    test.connectors,
    csms.url,
    null,
    null,
    null,
    {},
    [],
    OCPP_VERSION_STRING[test.version],
    { chargerCapabilities: test.charger },
    undefined,
    undefined,
    undefined,
    undefined,
    { clock, seed: test.name },
  );
  cp.logger.setEnabledTypes();
  cp.events.on("error", () => undefined);
  cp.onWireFrame((direction, raw) => note(direction, raw));
  for (const name of SESSION_EVENTS) {
    cp.events.on(name, (e) => note(name, e));
  }
  if (options.listening === "everything") {
    for (const name of REGISTER_EVENTS) {
      cp.events.on(name, (e) => note(name, e));
    }
  }
  for (const [key, value] of test.configuration) {
    cp.configuration.applyChange(key, value);
  }
  if (test.strategySeconds !== undefined) {
    for (const connector of cp.connectors.values()) {
      connector.autoMeterValueConfig = {
        ...connector.autoMeterValueConfig,
        enabled: true,
        intervalSeconds: test.strategySeconds,
      };
    }
  }

  const scale = options.pace.kind === "scaled" ? options.pace.scale : 1;
  const stepMs = options.pace.kind === "stepped" ? options.pace.stepMs : 60_000;
  const moveTo = async (atMs: number): Promise<void> => {
    for (;;) {
      const left = START + atMs - clock.now();
      const result = await time.advance(
        { by: Math.max(0, Math.min(left, stepMs)) / scale },
        // The in-memory CSMS answers within the turn of the event loop the
        // clock waits for anyway; what is unanswered after it (a CALL a reset
        // cut off) never will be.
        { ignoreUnanswered: ["CP-EQ"] },
      );
      if (!result.settled) throw new Error(`${test.name}: did not settle`);
      if (left <= stepMs) return;
    }
  };
  const stops: Array<() => Promise<void>> = [];
  const detach = time.attach(cp);
  try {
    cp.connect();
    await moveTo(0);
    for (const { atMs, action } of test.script) {
      await moveTo(atMs);
      try {
        const answer = perform(engine, cp, csms, action, stops, clock);
        if (action.do === "look") note("look", answer);
        else if (answer instanceof Promise) {
          answer.catch((e: Error) =>
            note("refused", `${action.do} ${e.message}`),
          );
        }
      } catch (e) {
        note("refused", `${action.do} ${(e as Error).message}`);
      }
      await moveTo(atMs);
    }
    await moveTo(test.durationMs);
    note("look", look(cp));
    return record;
  } finally {
    for (const stop of stops) await stop();
    detach();
    cp.dispose();
    await csms.stop();
  }
}

function perform(
  engine: Engine,
  cp: ChargePoint,
  csms: FakeCsms,
  action: Action,
  stops: Array<() => Promise<void>>,
  clock: SimClock,
): unknown {
  switch (action.do) {
    case "look":
      return look(cp);
    case "plugIn":
      cp.evPlugIn(action.connector);
      return;
    case "unplug":
      cp.evDisconnected(action.connector);
      return;
    case "ready":
      cp.evSetReady(action.connector, action.ready);
      return;
    case "vehicle":
      cp.getConnector(action.connector)!.applyEvSettingsOverride(
        action.settings,
      );
      return;
    case "start":
      return cp.startTransaction("TAG", action.connector);
    case "stop":
      cp.stopTransaction(action.connector);
      return;
    case "status":
      cp.updateConnectorStatus(action.connector, action.status as never);
      return;
    case "sample":
      cp.sendMeterValue(action.connector);
      return;
    case "configure":
      cp.configuration.applyChange(action.key, action.value);
      return;
    case "externalLimit":
      engine.externalLimitsOf(cp).set({
        connectorId: action.connector,
        source: "ems",
        maxPowerW: action.maxPowerW,
        ttlMs: action.ttlMs,
      });
      return;
    case "csms":
      csms.callNoWait(action.action, action.payload);
      return;
    case "disconnect":
      cp.disconnect();
      return;
    case "drop":
      csms.dropConnection();
      return;
    case "connect":
      cp.connect();
      return;
    case "powerLoss":
      cp.powerLoss();
      return;
    case "powerRestore":
      cp.restorePower();
      return;
    case "scenario": {
      const run = engine.startScenario(
        { cp, clock } as never,
        engine.definition(action.steps),
      );
      stops.push(() => run.stop());
      return;
    }
    case "behavior":
      cp.loadBehavior(action.behavior);
      return;
  }
}
