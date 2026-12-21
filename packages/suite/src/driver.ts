/**
 * The one seam between the suite runner and a simulator (#1164).
 *
 * Everything the runner needs from a station goes through `StationDriver`:
 * list the templates, open a fresh station, read what the CSMS answered to its
 * BootNotification, run one template, close. The port carries only serialisable
 * data (strings, numbers, plain objects) and no type of the simulator core, so
 * an adapter over the JSON-Lines / daemon contract can replace the in-process
 * implementation of `apps/cli` without touching this package. See
 * docs/entities/suite-driver.md.
 */

/** The wire names of the OCPP-J versions a suite can target. */
export type SuiteOcppVersion = "OCPP-1.6J" | "OCPP-2.0.1" | "OCPP-2.1";

/** What the runner knows about a template before it runs it. */
export interface TemplateInfo {
  readonly id: string;
  readonly name?: string;
  /** Versions the template is written for: "1.6", "2.0.1", "2.1". */
  readonly ocppVersions: readonly string[];
  /**
   * Optional labels (`--tag`). Read from template metadata when the template
   * carries them; absent otherwise.
   */
  readonly tags?: readonly string[];
  /** Specification requirement ids the template checks; absent when none. */
  readonly specRefs?: readonly string[];
  /** Number of assertions the template declares; 0 means it can only SKIP. */
  readonly assertionCount: number;
  /**
   * CSMS-initiated calls the template waits for (action names), when known.
   * Reserved for the SKIP rules of #1166; the runner does not read it yet.
   */
  readonly csmsCalls?: readonly string[];
  /**
   * What the template needs from outside the simulator (#1166): the hook names
   * of its CSMS-waiting nodes and the profile keys its `$from` references read
   * (`id_tokens.valid`). Absent when the driver cannot tell; the runner then
   * has nothing to SKIP on.
   */
  readonly needs?: {
    readonly hooks: readonly string[];
    readonly profileKeys: readonly string[];
  };
}

/**
 * "Error" is a CALLERROR to the BootNotification (with its RPC error code in
 * `errorCode`): the registration cannot proceed, and waiting would not help.
 */
export type BootStatus = "Accepted" | "Pending" | "Rejected" | "Error";

/** The CSMS's answer to one BootNotification. */
export interface BootAnswer {
  readonly status: BootStatus;
  /** The `interval` the CSMS gave, in seconds; 0 when it gave none. */
  readonly intervalSeconds: number;
  /** The RPC error code, for status "Error". */
  readonly errorCode?: string;
}

export type AssertionStatus = "passed" | "failed" | "skipped" | "blocked";

export interface AssertionRecord {
  readonly id: string;
  readonly type: string;
  readonly status: AssertionStatus;
  readonly description: string;
  readonly detail?: string;
  /** "failure" decides FAIL; "warning" decides WARN. */
  readonly severity: "failure" | "warning";
  /** `seq` of the transcript frames the assertion is about. */
  readonly frameRefs?: readonly number[];
}

/** One frame of the run transcript, already redacted by the simulator. */
export interface FrameRecord {
  readonly seq: number;
  readonly ts: string;
  readonly direction: string;
  readonly kind: "call" | "callresult" | "callerror";
  readonly uniqueId: string;
  readonly action?: string;
  readonly payload?: unknown;
  readonly errorCode?: string;
  readonly errorDescription?: string;
}

export type RunVerdict = "PASS" | "FAIL" | "BLOCKED" | "SKIPPED";

/** The record of one template run. */
export interface RunResult {
  readonly runId: string;
  readonly verdict: RunVerdict;
  /** Verdict of the warning-severity assertions. */
  readonly compatibilityVerdict: "PASS" | "WARNING" | "FAIL" | "SKIPPED";
  readonly executionState: "completed" | "error";
  readonly durationMs: number;
  readonly assertions: readonly AssertionRecord[];
  readonly transcript: readonly FrameRecord[];
  readonly errors: readonly string[];
  /**
   * True when the run was stopped because it hit the cap the runner gave it
   * (`RunTemplateOptions.timeoutMs`). A `maxDurationSeconds` the template
   * declares itself is a normal end and does not set this.
   */
  readonly timedOut?: boolean;
  /**
   * The connection to the CSMS dropped during the run, and the template does
   * not cause or expect that (a reboot, a network simulation, a connection
   * trigger). The driver decides; absent when the connection held.
   */
  readonly connectionLoss?: {
    readonly count: number;
    readonly code: number;
    readonly reason: string;
  };
  /** True when someone stopped the run before it reached its end. */
  readonly stopped?: boolean;
  /** The judgement of the CSMS answers (#1167); absent when none was made. */
  readonly responseValidation?: ResponseValidationRecord;
}

/**
 * What a CSMS answer that breaks the protocol does to the verdict (#1167):
 * `warning` is a WARN, `failing` a FAIL. `suite run` uses `failing`, and
 * `warning` with `--lenient`.
 */
export type SuiteValidationMode = "warning" | "failing";

/** The CSMS answers of a run that broke the protocol (#1167). */
export interface ResponseValidationRecord {
  readonly mode: string;
  /** Answers that were matched to a call and judged. */
  readonly checked: number;
  readonly violations: ReadonlyArray<{
    readonly kind: string;
    readonly action: string;
    readonly uniqueId: string;
    /** Transcript `seq` of the answer; -1 for the BootNotification answer of
     *  the setup gate, which came before the run's transcript starts. */
    readonly frameRef: number;
    readonly issues: readonly string[];
  }>;
}

export interface RunTemplateOptions {
  /** How response violations count; absent: they are listed only. */
  readonly validateResponses?: SuiteValidationMode;
  /**
   * The cap for this template: the driver must end the run, or give up on it,
   * after this many milliseconds. The runner enforces the cap on its side too.
   */
  readonly timeoutMs: number;
}

/** One open station: one connection, used for one template. */
export interface Station {
  /**
   * The next BootNotification answer not yet reported, or null when none came
   * within `timeoutMs`. Answers that arrived earlier are kept, in order.
   */
  nextBootAnswer(timeoutMs: number): Promise<BootAnswer | null>;
  /** Sends BootNotification again (after a Pending answer). */
  resendBoot(): Promise<void>;
  /**
   * Runs one template to its end and returns its record. Rejects only when the
   * run could not be made at all; a failing template still resolves.
   */
  runTemplate(
    templateId: string,
    options: RunTemplateOptions,
  ): Promise<RunResult>;
  /** Stops anything still running and drops the connection. */
  close(): Promise<void>;
}

export interface StationDriver {
  listTemplates(): Promise<readonly TemplateInfo[]>;
  /**
   * A new station, connected to the CSMS. Rejects with the reason when the
   * CSMS cannot be reached or refuses the upgrade; the runner reports that as
   * a setup error.
   */
  open(): Promise<Station>;
}

/** A condition that stops the whole run (exit code 2). */
export class SetupError extends Error {
  override readonly name = "SetupError";
}
