import {
  type AssertionRecord,
  type BootAnswer,
  type RunResult,
  type Station,
  type StationDriver,
  type TemplateInfo,
} from "../driver";

export function template(
  id: string,
  extra: Partial<TemplateInfo> = {},
): TemplateInfo {
  return { id, ocppVersions: ["1.6"], assertionCount: 1, ...extra };
}

export function run(
  verdict: RunResult["verdict"],
  extra: Partial<RunResult> = {},
): RunResult {
  return {
    runId: "run-1",
    verdict,
    compatibilityVerdict: "PASS",
    executionState: "completed",
    durationMs: 10,
    assertions: [passedAssertion],
    transcript: [],
    errors: [],
    ...extra,
  };
}

export const passedAssertion: AssertionRecord = {
  id: "ok",
  type: "ocpp_present",
  status: "passed",
  description: "ok",
  severity: "failure",
};

export function failed(id: string, detail = "nope"): AssertionRecord {
  return {
    id,
    type: "ocpp_present",
    status: "failed",
    description: id,
    detail,
    severity: "failure",
  };
}

export interface FakeScript {
  templates: TemplateInfo[];
  /** Per opened station (0-based), the boot answers it gives in order. */
  boot?: (n: number) => BootAnswer[];
  /** Per template id: the run, or a function that never settles. */
  runs?: Record<string, RunResult | "hang" | Error>;
  /** Throw this from open() for the n-th station. */
  openError?: (n: number) => Error | undefined;
}

export interface FakeLog {
  opened: number;
  closed: number;
  resent: number;
  waitsMs: number[];
}

export function fakeDriver(script: FakeScript): {
  driver: StationDriver;
  log: FakeLog;
} {
  const log: FakeLog = { opened: 0, closed: 0, resent: 0, waitsMs: [] };
  const driver: StationDriver = {
    async listTemplates() {
      return script.templates;
    },
    async open() {
      const n = log.opened++;
      const err = script.openError?.(n);
      if (err) throw err;
      const answers = [
        ...(script.boot?.(n) ?? [{ status: "Accepted", intervalSeconds: 0 }]),
      ];
      const station: Station = {
        async nextBootAnswer() {
          return answers.shift() ?? null;
        },
        async resendBoot() {
          log.resent++;
        },
        async runTemplate(id) {
          const r = script.runs?.[id] ?? run("PASS");
          if (r === "hang") return new Promise<RunResult>(() => undefined);
          if (r instanceof Error) throw r;
          return r;
        },
        async close() {
          log.closed++;
        },
      };
      return station;
    },
  };
  return { driver, log };
}
