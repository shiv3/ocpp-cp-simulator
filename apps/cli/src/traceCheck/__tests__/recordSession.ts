// Runs a bundled scenario template on a VirtualClock (the behavior test
// harness, packages/core/src/test/behavior) and returns the wire frames as
// trace v1.1 records stamped with the virtual time they crossed the wire.
import type { WireFrame } from "@ocpp-cp-simulator/core/test/goldenWire/FakeCsms";
import {
  runBehavior,
  type BehaviorRun,
  type RunBehaviorOptions,
} from "@ocpp-cp-simulator/core/test/behavior/runBehavior";
import { startScenario } from "@ocpp-cp-simulator/core/test/behavior/runScenario";
import { scenarioTemplates } from "@ocpp-cp-simulator/core/utils/scenarioTemplates";
import type { InvariantRecord } from "@ocpp-cp-simulator/trace/invariants/types";

const KIND = {
  call: "CALL",
  result: "CALLRESULT",
  error: "CALLERROR",
} as const;

export interface RecordedSession {
  readonly records: InvariantRecord[];
  readonly run: BehaviorRun;
}

export interface RecordOptions extends Omit<RunBehaviorOptions, "version"> {
  readonly version: "1.6" | "2.0.1";
  /** Virtual milliseconds the template runs, in 1 s steps. */
  readonly runMs: number;
  /** After the boot, before the template starts (CSMS configuration, plug-in). */
  readonly setup?: (run: BehaviorRun) => Promise<void>;
  /** Runs beside the template (CSMS calls at given times). */
  readonly drive?: (run: BehaviorRun) => Promise<void>;
}

/** Frames as records; `stamps` holds the virtual time of each frame. */
export function framesToRecords(
  frames: readonly WireFrame[],
  stamps: readonly number[],
  ocppVersion: string,
): InvariantRecord[] {
  const actions = new Map<string, string>();
  const out: InvariantRecord[] = [];
  frames.forEach((f, i) => {
    if (f.kind === "raw") return;
    const direction = f.dir === "CP>" ? "cp-to-csms" : "csms-to-cp";
    if (f.kind === "call" && f.action)
      actions.set(`${direction}|${f.id}`, f.action);
    const other = f.dir === "CP>" ? "csms-to-cp" : "cp-to-csms";
    const action =
      f.kind === "call" ? f.action : actions.get(`${other}|${f.id}`);
    out.push({
      timestamp: new Date(stamps[i]).toISOString(),
      ocppVersion,
      chargePointId: "CP-GOLDEN",
      direction,
      messageType: KIND[f.kind],
      messageId: f.id,
      ...(action !== undefined ? { action } : {}),
      payload: f.payload,
    });
  });
  return out;
}

/** Runs template `id` and records every frame from the boot on. */
export async function recordTemplate(
  id: string,
  options: RecordOptions,
): Promise<RecordedSession> {
  const { runMs, setup, drive, ...rest } = options;
  const run = await runBehavior(rest);
  const stamps: number[] = run.csms.frames.map(() => run.clock.now());
  run.csms.onFrame = () => stamps.push(run.clock.now());
  try {
    await setup?.(run);
    const template = scenarioTemplates.find((t) => t.id === id);
    if (!template) throw new Error(`no template ${id}`);
    startScenario(run, template.createScenario("CP-GOLDEN", 1));
    const driving = drive?.(run);
    await run.advanceInSteps(runMs, 1000);
    await driving;
  } catch (error) {
    await run.dispose();
    throw error;
  } finally {
    run.csms.onFrame = null;
  }
  return {
    records: framesToRecords(run.csms.frames, stamps, options.version),
    run,
  };
}
