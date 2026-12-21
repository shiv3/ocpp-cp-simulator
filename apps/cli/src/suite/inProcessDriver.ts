import type {
  BootAnswer,
  RunResult,
  Station,
  StationDriver,
  TemplateInfo,
} from "@ocpp-cp-simulator/suite/driver";
import type { ScenarioRunResult } from "@ocpp-cp-simulator/core/cp/application/verification/ScenarioAssertions";
import { isOcppVersion } from "@ocpp-cp-simulator/core/cp/domain/types/OcppVersion";
import { probeConnection } from "@ocpp-cp-simulator/core/cp/infrastructure/transport/ws/connectionProbe";
import { scenarioTemplates } from "@ocpp-cp-simulator/core/utils/scenarioTemplates";
import { createStandaloneChargePointRuntime } from "../cli/standaloneRuntime";
import { lookupHost } from "../server/rpc/cpProbe";
import {
  getSingleCpCommandOps,
  getSingleCpEventSource,
} from "../singleCpTarget";
import type { CLIOptions } from "../types";

const CONNECTOR_ID = 1;
/** How long the run may take to wind up after it was told to stop. */
const STOP_GRACE_MS = 3_000;

/**
 * The in-process `StationDriver` (#1164): a fresh `CLIChargePointService` per
 * station, driven through the same command table JSON-Lines mode uses. It
 * leaves no state behind; there is no daemon and no database.
 */
export function createInProcessDriver(options: CLIOptions): StationDriver {
  return {
    async listTemplates() {
      return scenarioTemplates.map(toTemplateInfo);
    },
    async open() {
      return openStation(options);
    },
  };
}

function toTemplateInfo(t: (typeof scenarioTemplates)[number]): TemplateInfo {
  // `tags` is optional template metadata; read it without depending on a
  // field the template type may not carry yet.
  const tags = (t as { tags?: unknown }).tags;
  return {
    id: t.id,
    name: t.name,
    ocppVersions: t.ocppVersions,
    assertionCount: t.assertions.length,
    ...(Array.isArray(tags)
      ? { tags: tags.filter((x): x is string => typeof x === "string") }
      : {}),
    ...(t.csmsExpectations?.calls
      ? { csmsCalls: t.csmsExpectations.calls.map((c) => c.action) }
      : {}),
  };
}

async function openStation(options: CLIOptions): Promise<Station> {
  const runtime = createStandaloneChargePointRuntime(options, null);
  const ops = getSingleCpCommandOps(runtime);
  const events = getSingleCpEventSource(runtime);

  // Boot answers and finished runs are collected from the first moment, so
  // none is missed between connect() and the first look.
  const bootAnswers: BootAnswer[] = [];
  const bootWaiters: Array<() => void> = [];
  const recorded: Array<{ scenarioId: string; runId: string }> = [];
  const recordedWaiters: Array<() => void> = [];
  const wake = (list: Array<() => void>): void => {
    for (const w of list.splice(0)) w();
  };
  const unsubscribe = events.onEvent((evt) => {
    if (evt.event === "boot_notification") {
      const d = evt.data as { status: BootAnswer["status"]; interval?: number };
      bootAnswers.push({
        status: d.status,
        intervalSeconds: typeof d.interval === "number" ? d.interval : 0,
      });
      wake(bootWaiters);
    } else if (evt.event === "scenario_run_recorded") {
      recorded.push({ scenarioId: evt.data.scenarioId, runId: evt.data.runId });
      wake(recordedWaiters);
    }
  });

  const dispose = async (): Promise<void> => {
    unsubscribe();
    try {
      await ops.disconnect();
    } catch {
      // The socket may be gone already.
    }
    runtime.cleanup();
  };

  try {
    await ops.connect();
  } catch (err) {
    const message = await describeConnectFailure(options, err);
    await dispose();
    throw new Error(message, { cause: err });
  }

  const waitFor = async (
    ready: () => boolean,
    waiters: Array<() => void>,
    timeoutMs: number,
  ): Promise<boolean> => {
    const deadline = Date.now() + timeoutMs;
    while (!ready()) {
      const left = deadline - Date.now();
      if (left <= 0) return false;
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, left);
        waiters.push(() => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
    return true;
  };

  return {
    async nextBootAnswer(timeoutMs) {
      const got = await waitFor(
        () => bootAnswers.length > 0,
        bootWaiters,
        timeoutMs,
      );
      return got ? (bootAnswers.shift() ?? null) : null;
    },
    async resendBoot() {
      await ops.sendOcppCall({
        action: "BootNotification",
        payload: bootPayload(options),
        applyResponse: true,
      });
    },
    async runTemplate(templateId, runOptions) {
      const started = Date.now();
      const { scenarioId } = await ops.runScenarioTemplate(
        CONNECTOR_ID,
        templateId,
        undefined,
        {
          strict: false,
          once: true,
          maxDurationSeconds: Math.max(
            1,
            Math.ceil(runOptions.timeoutMs / 1000),
          ),
        },
      );
      const done = (): boolean =>
        recorded.some((r) => r.scenarioId === scenarioId);
      let timedOut = false;
      if (
        !(await waitFor(
          done,
          recordedWaiters,
          runOptions.timeoutMs + STOP_GRACE_MS,
        ))
      ) {
        // The engine cap did not end it: stop it, and give it a moment to
        // write its record.
        timedOut = true;
        await ops.stopScenario(CONNECTOR_ID, scenarioId).catch(() => undefined);
        await waitFor(done, recordedWaiters, STOP_GRACE_MS);
      }
      const entry = recorded.find((r) => r.scenarioId === scenarioId);
      const report = entry
        ? await ops.getScenarioReport(CONNECTOR_ID, scenarioId, entry.runId)
        : null;
      if (!report) {
        return {
          runId: entry?.runId ?? "",
          verdict: "BLOCKED",
          compatibilityVerdict: "SKIPPED",
          executionState: "error",
          durationMs: Date.now() - started,
          assertions: [],
          transcript: [],
          errors: ["the run left no report"],
          timedOut,
        };
      }
      return { ...toRunResult(report), ...(timedOut ? { timedOut } : {}) };
    },
    close: dispose,
  };
}

function toRunResult(report: ScenarioRunResult): RunResult {
  return {
    runId: report.runId,
    verdict: report.verdict,
    compatibilityVerdict: report.compatibilityVerdict,
    executionState: report.executionState,
    durationMs: report.durationMs,
    assertions: report.assertions,
    transcript: report.transcript,
    errors: report.errors,
  };
}

/** The BootNotification payload of the station's own identity (for a resend). */
function bootPayload(options: CLIOptions): Record<string, unknown> {
  const version = options.ocppVersion ?? "OCPP-1.6J";
  if (version === "OCPP-1.6J") {
    return {
      chargePointVendor: options.vendor,
      chargePointModel: options.model,
    };
  }
  return {
    reason: "PowerUp",
    chargingStation: { vendorName: options.vendor, model: options.model },
  };
}

/**
 * The message for a station that could not connect: the probe's classified
 * answer (DNS, TLS, refused upgrade...) when the probe can say more than the
 * socket did, the socket's own error otherwise.
 */
async function describeConnectFailure(
  options: CLIOptions,
  err: unknown,
): Promise<string> {
  const original = err instanceof Error ? err.message : String(err);
  const version = options.ocppVersion ?? "OCPP-1.6J";
  if (!isOcppVersion(version)) return original;
  try {
    const probe = await probeConnection(
      {
        baseUrl: options.wsUrl,
        chargePointId: options.cpId ?? "",
        ocppVersion: version,
        basicAuth: options.basicAuth,
        securityProfile: options.securityProfile,
        authorizationKey: options.authorizationKey,
        ...(options.tls ? { tls: options.tls } : {}),
        ...(options.transport?.ws ? { ws: options.transport.ws } : {}),
        extraHeaders: options.extraWsHeaders,
        extraSubprotocols: options.extraWsSubprotocols,
      },
      { lookup: lookupHost },
    );
    if (probe.ok) return original;
    return `${probe.code} at ${probe.stage}${
      probe.httpStatus !== undefined ? ` (HTTP ${probe.httpStatus})` : ""
    }: ${probe.message}`;
  } catch {
    return original;
  }
}
