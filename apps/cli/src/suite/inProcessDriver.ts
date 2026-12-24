import type {
  BootAnswer,
  RunResult,
  Station,
  StationDriver,
  TemplateInfo,
} from "@ocpp-cp-simulator/suite/driver";
import { isOcppVersion } from "@ocpp-cp-simulator/core/cp/domain/types/OcppVersion";
import { probeConnection } from "@ocpp-cp-simulator/core/cp/infrastructure/transport/ws/connectionProbe";
import { scenarioTemplates } from "@ocpp-cp-simulator/core/utils/scenarioTemplates";
import {
  HOOKED_NODE_TYPES,
  scenarioNeeds,
} from "@ocpp-cp-simulator/core/scenario/scenarioNeeds";
import type { Frame } from "@ocpp-cp-simulator/core/cp/application/verification/ocpp";
import {
  profileKeysOfCall,
  type ExpectedCall,
} from "@ocpp-cp-simulator/suite/hookCall";
import type { HookRunner } from "@ocpp-cp-simulator/suite/hookRunner";
import {
  templateProfile,
  type Profile,
} from "@ocpp-cp-simulator/suite/profile";
import { toRunResult } from "./runResult";
import { createCallHooks, transformFor } from "./hookCalls";
import {
  frameOfLog,
  judgeBootAnswers,
  withBootValidation,
} from "./responseJudge";
import { createStandaloneChargePointRuntime } from "../cli/standaloneRuntime";
import { lookupHost } from "../server/rpc/cpProbe";
import {
  getSingleCpCommandOps,
  getSingleCpEventSource,
} from "../singleCpTarget";
import type { CLIOptions } from "../types";

const BOOT_CALLERROR =
  /^Received CALLERROR for message \S+ \(action=BootNotification\): (\{.*\})$/s;
/** How long the run may take to wind up after it was told to stop. */
const STOP_GRACE_MS = 3_000;
/** How long `close()` waits for the close handshake of the socket to finish. */
export const DISCONNECT_WAIT_MS = 2_000;
/**
 * Between two templates the CSMS may still be closing the previous connection of
 * the same station id and refuse the next one for a moment. A connect that fails
 * after at least one station of the run was connected is retried with a growing
 * pause (first pause, doubled each time) until this budget is used up. The first
 * connect of a run is never retried.
 */
export const RECONNECT_FIRST_PAUSE_MS = 100;
export const RECONNECT_BUDGET_MS = 5_000;
/**
 * How long closing a station waits for the CSMS to answer the stop of a
 * transaction the template left running (#1202). It comes before the close
 * handshake wait and stays inside the suite's own `closeTimeoutMs` (10 s).
 */
export const OPEN_TRANSACTIONS_WAIT_MS = 4_000;

/**
 * What only the process that starts `suite run` can give a station (#1166):
 * the hook runner and the profile. They are not part of the `StationDriver`
 * port, which carries serialisable data only; a driver over another transport
 * would receive hook requests as messages (docs/entities/suite-driver.md).
 */
export interface DriverExtras {
  readonly profile?: Profile;
  readonly hookRunner?: HookRunner;
  /** The connector the templates run on. Default 1. */
  readonly connectorId?: number;
  /** Ends the waiting between connect attempts (an interrupted run). */
  readonly signal?: AbortSignal;
  /** Where the one-line note about a retried connect goes. Default stderr. */
  readonly note?: (line: string) => void;
}

/** What the driver remembers between the stations of one run. */
interface RunState {
  /** A station of this run has connected before. */
  connectedOnce: boolean;
}

/** One connect attempt failed; `describeConnectFailure` has not run yet. */
class ConnectAttemptError extends Error {
  override readonly name = "ConnectAttemptError";
}

/**
 * The in-process `StationDriver` (#1164): a fresh `CLIChargePointService` per
 * station, driven through the same command table JSON-Lines mode uses. It
 * leaves no state behind; there is no daemon and no database.
 */
export function createInProcessDriver(
  options: CLIOptions,
  extras: DriverExtras = {},
): StationDriver {
  const state: RunState = { connectedOnce: false };
  return {
    async listTemplates() {
      return bundledTemplateInfos();
    },
    async open() {
      return openStationWithRetry(options, extras, state);
    },
  };
}

/** The bundled templates as the runner sees them (also `suite list`). */
export function bundledTemplateInfos(): TemplateInfo[] {
  return scenarioTemplates.map(toTemplateInfo);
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
    ...(t.specRefs && t.specRefs.length > 0 ? { specRefs: t.specRefs } : {}),
    needs: needsOf(t),
    ...(t.csmsExpectations?.calls
      ? { csmsCalls: t.csmsExpectations.calls.map((c) => c.action) }
      : {}),
  };
}

/**
 * What a template needs from a profile: its hooks and `$from` keys (core), and
 * the profile keys the call examples of its hooked nodes use (`<uploadUrl>`
 * needs `upload_url`).
 */
function needsOf(t: (typeof scenarioTemplates)[number]): TemplateInfo["needs"] {
  const definition = t.createScenario("suite", 1);
  const needs = scenarioNeeds(definition);
  const hooked = new Set(
    definition.nodes
      .filter((n) => HOOKED_NODE_TYPES.has(String(n.type)))
      .map((n) => n.id),
  );
  const keys = new Set(needs.profileKeys);
  for (const call of (t.csmsExpectations?.calls ?? []) as ExpectedCall[]) {
    if (call.node !== undefined && hooked.has(call.node)) {
      for (const key of profileKeysOfCall(call)) keys.add(key);
    }
  }
  return { hooks: needs.hooks, profileKeys: [...keys].sort() };
}

const sleep = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const done = (): void => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener("abort", done, { once: true });
  });

/**
 * Opens a station. After the first station of the run has connected, a failed
 * connect is retried within RECONNECT_BUDGET_MS (any failure: Bun hides the HTTP
 * status and other servers may just drop the socket); the diagnosis of the
 * failure runs once, after the last attempt. The first connect is not retried.
 */
async function openStationWithRetry(
  options: CLIOptions,
  extras: DriverExtras,
  state: RunState,
): Promise<Station> {
  const started = Date.now();
  let attempts = 0;
  let pause = RECONNECT_FIRST_PAUSE_MS;
  for (;;) {
    attempts += 1;
    try {
      const station = await openStation(options, extras);
      state.connectedOnce = true;
      if (attempts > 1) {
        const note =
          extras.note ?? ((line: string) => process.stderr.write(`${line}\n`));
        note(
          `suite: connecting ${options.cpId ?? "the station"} took ${attempts} attempts in ${Date.now() - started} ms: the CSMS was still closing the previous connection`,
        );
      }
      return station;
    } catch (err) {
      if (!(err instanceof ConnectAttemptError)) throw err;
      const left = RECONNECT_BUDGET_MS - (Date.now() - started);
      if (!state.connectedOnce || left <= 0 || extras.signal?.aborted) {
        throw new Error(await describeConnectFailure(options, err.cause), {
          cause: err,
        });
      }
      await sleep(Math.min(pause, left), extras.signal);
      pause *= 2;
    }
  }
}

async function openStation(
  options: CLIOptions,
  extras: DriverExtras,
): Promise<Station> {
  const CONNECTOR_ID = extras.connectorId ?? 1;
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
  const losses: Array<{ code: number; reason: string }> = [];
  // Every frame of this connection, for judging the BootNotification answer
  // that came before the run (#1167).
  const connectionFrames: Frame[] = [];
  let closing = false;
  // The socket has closed (the close handshake is done), seen or not by close().
  let socketClosed = false;
  let connected = false;
  const closedWaiters: Array<() => void> = [];
  const unsubscribe = events.onEvent((evt) => {
    if (evt.event === "disconnected") {
      socketClosed = true;
      wake(closedWaiters);
      if (!closing) {
        const d = evt.data as { code?: number; reason?: string };
        losses.push({ code: d.code ?? 0, reason: String(d.reason ?? "") });
      }
    } else if (evt.event === "log") {
      const frame = frameOfLog(String(evt.data.message));
      if (frame) connectionFrames.push(frame);
      // A CALLERROR to BootNotification raises no boot_notification event; the
      // station logs it with the action. Registration cannot go on from it.
      const m = BOOT_CALLERROR.exec(String(evt.data.message));
      if (m) {
        let errorCode = "";
        try {
          errorCode = String(
            (JSON.parse(m[1]) as { errorCode?: unknown }).errorCode ?? "",
          );
        } catch {
          // keep the empty code
        }
        bootAnswers.push({ status: "Error", intervalSeconds: 0, errorCode });
        wake(bootWaiters);
      }
    } else if (evt.event === "boot_notification") {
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

  // After the run record exists and the report is read (or the run was capped,
  // failed or interrupted): end what the template left running, with the
  // station's own stop path, so the next station of the run does not meet it
  // as a concurrent transaction. Reason Other / trigger AbnormalCondition: the
  // stop is neither the driver's (Local) nor the CSMS's (Remote), see
  // DAEMON_STOP_REASON. Nothing here reaches a report; a failure is one note.
  const endOpenTransactions = async (): Promise<void> => {
    const note =
      extras.note ?? ((line: string) => process.stderr.write(`${line}\n`));
    try {
      const report = await runtime.stopOpenTransactions(
        OPEN_TRANSACTIONS_WAIT_MS,
      );
      if (report.stopped === 0) return;
      const who = options.cpId ?? "the station";
      if (report.delivered < report.stopped) {
        note(
          `suite: ${report.stopped - report.delivered} transaction(s) of ${who} could not be ended before the next template (no answer within ${OPEN_TRANSACTIONS_WAIT_MS} ms or the connection is gone)`,
        );
      } else if (report.refused) {
        note(
          `suite: the CSMS refused the end of ${report.refused} transaction(s) of ${who} (CALLERROR)`,
        );
      }
    } catch (err) {
      note(
        `suite: could not end the open transactions of ${options.cpId ?? "the station"}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  };

  const dispose = async (): Promise<void> => {
    closing = true;
    if (connected) await endOpenTransactions();
    try {
      await ops.disconnect();
      // The next station of the run uses the same id: let the close handshake
      // finish (bounded) before it opens.
      if (connected && !socketClosed) {
        await waitFor(() => socketClosed, closedWaiters, DISCONNECT_WAIT_MS);
      }
    } catch {
      // The socket may be gone already.
    }
    unsubscribe();
    runtime.cleanup();
  };

  try {
    await ops.connect();
    connected = true;
  } catch (err) {
    await dispose();
    throw new ConnectAttemptError("connect failed", { cause: err });
  }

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
      // The station's own BootNotification: the same payload and reason it
      // sent at connect, built by core.
      runtime.resendBoot();
    },
    async runTemplate(templateId, runOptions) {
      const started = Date.now();
      const lossesBefore = losses.length;
      const bootViolations = judgeBootAnswers(
        connectionFrames.slice(),
        options.ocppVersion ?? "OCPP-1.6J",
      );
      // No maxDurationSeconds: the engine treats that as a normal end of the
      // run, which would let a capped run pass. The cap is ours, and a
      // template's own maxDurationSeconds stays a normal end.
      const { scenarioId } = runtime.runTemplateWith(CONNECTOR_ID, templateId, {
        strict: false,
        ...(runOptions.validateResponses
          ? { validateResponses: runOptions.validateResponses }
          : {}),
        ...(extras.hookRunner && extras.profile
          ? {
              hooks: createCallHooks({
                runner: extras.hookRunner,
                profile: extras.profile,
                templateId,
                ocppVersion: options.ocppVersion ?? "OCPP-1.6J",
              }),
            }
          : {}),
        ...(extras.profile ? { profile: templateProfile(extras.profile) } : {}),
        ...(transformFor(templateId, extras.profile)
          ? { transformScenario: transformFor(templateId, extras.profile) }
          : {}),
      });
      const done = (): boolean =>
        recorded.some((r) => r.scenarioId === scenarioId);
      let timedOut = false;
      if (!(await waitFor(done, recordedWaiters, runOptions.timeoutMs))) {
        // The cap is reached: stop the run, and give it a moment to write
        // its record.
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
      const lost = expectsDisconnect(templateId)
        ? []
        : losses.slice(lossesBefore);
      const last = lost[lost.length - 1];
      const result: RunResult = {
        ...toRunResult(report),
        ...(timedOut ? { timedOut } : {}),
        ...(last
          ? {
              connectionLoss: {
                count: lost.length,
                code: last.code,
                reason: last.reason,
              },
            }
          : {}),
      };
      return withBootValidation(
        result,
        report.responseValidation,
        bootViolations,
        runOptions.validateResponses,
      );
    },
    close: dispose,
  };
}

/**
 * Whether the template itself causes or expects the connection to drop: a
 * connection trigger, a Reset it waits for (the station reboots), so a drop is
 * part of its story and not a failure of the CSMS.
 */
export function expectsDisconnect(templateId: string): boolean {
  const template = scenarioTemplates.find((t) => t.id === templateId);
  if (!template) return false;
  if (template.csmsExpectations?.calls?.some((c) => c.action === "Reset")) {
    return true;
  }
  const nodes = template.createScenario("suite", 1).nodes as ReadonlyArray<{
    type?: string;
    data?: { action?: string };
  }>;
  return nodes.some(
    (n) =>
      n.type === "connectionTrigger" ||
      (n.type === "csmsCallTrigger" && n.data?.action === "Reset"),
  );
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
