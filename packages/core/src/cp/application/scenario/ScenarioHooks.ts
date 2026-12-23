/**
 * The port through which a run asks the outside world to make the CSMS do
 * something (#1166): a `csmsCallTrigger` with a `hook` runs the named hook,
 * then waits for the CSMS call it should cause.
 *
 * Core never starts a process and imports nothing from Node: it also runs in
 * the browser and in k6. An embedder that can (today the suite's driver in the
 * CLI) supplies an implementation per run, as an option of the run; it never
 * travels through RPC, JSON-Lines, MCP or the scenario file. Without one a
 * `hook` is only a hint and the node waits exactly as it does without it.
 */

/** What the hook is told about the run. Every value is a string or number;
 *  `idToken` and `transactionId` are empty when there is none. */
export interface ScenarioHookContext {
  /** The station's charge point id. */
  readonly cpId: string;
  readonly connectorId: number;
  /** The EVSE the connector belongs to (equals the connector id on 1.6). */
  readonly evseId: number;
  /** The id token of the connector's running transaction, else "". */
  readonly idToken: string;
  /** The running transaction's id in the form the CSMS knows: the number the
   *  CSMS assigned (1.6), the UUID the station sent (2.x); "" when none, or
   *  when a 1.6 StartTransaction.conf had not assigned one before the wait
   *  ({@link ScenarioHooks.transactionIdWaitMs}) was over. */
  readonly transactionId: string;
  /** The id of the node that waits for the call the hook causes. */
  readonly nodeId: string;
  /** Milliseconds the run waited for the transaction id before starting the
   *  hook; the embedder counts them within the hook's own time limit. */
  readonly waitedMs: number;
}

/** How a hook ended. `exitCode` is null when it was killed (timeout). */
export interface ScenarioHookResult {
  readonly exitCode: number | null;
  readonly timedOut: boolean;
  /** The end of what the hook wrote to stderr; the node redacts and bounds it. */
  readonly stderrTail: string;
}

export interface ScenarioHooks {
  /**
   * How long (ms) the run may wait, before it starts a hook, for the id of a
   * transaction whose 1.6 StartTransaction.conf has not arrived yet. Absent
   * or 0: the hook starts at once with an empty id. No transaction: no wait.
   */
  readonly transactionIdWaitMs?: number;
  /**
   * Run the hook `name`. `signal` aborts it (the run was stopped, the node's
   * timeout expired, the wait was withdrawn): the implementation must stop
   * the hook and everything it started. A rejection fails the node with its
   * message (for example a name the implementation does not know).
   */
  run(
    name: string,
    context: ScenarioHookContext,
    signal: AbortSignal,
  ): Promise<ScenarioHookResult>;
}

/** The longest stderr tail a node reports. */
export const HOOK_STDERR_TAIL_MAX = 2000;
