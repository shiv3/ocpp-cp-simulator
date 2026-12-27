/**
 * The behavior API (docs/concepts/charger-engine.md, "Behavior API"): types
 * only. A behavior is a plain TypeScript module that imports these types and
 * nothing else; it must not use module-scope mutable state, `Date`,
 * `Math.random` or timers, because every wait and every draw goes through
 * {@link BehaviorContext}.
 *
 * **`api: 1` is a preview**: it is not final until the charger-engine work is
 * on `main`, and a breaking change bumps `api`. Members marked EXPERIMENTAL
 * below (`raw`, `setConnectorStatus`, `onResume`, and the dormant meaning of
 * `useBehavior`) are the most likely to change. See "Stability" in
 * docs/concepts/charger-engine.md.
 *
 * The API has to work on k6 as well: nothing here needs `AbortController`,
 * `URL`, `structuredClone`, `queueMicrotask`, `performance`, async generators
 * or `for await`.
 */

import type { TariffCostView } from "./tariffCost";

/** What a behavior needs from the station that runs it. */
export type BehaviorCapability =
  "ocpp1.6" | "ocpp2.x" | "physical" | "raw-frames";

/** JSON-serializable data, the only kind of user state the engine holds. */
export type JsonValue =
  | string
  | number
  | boolean
  | null
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue };

/** A JSON object: what a behavior's params are. */
export type JsonObject = { readonly [key: string]: JsonValue };

/**
 * The subset of JSON Schema a behavior's `params` may use. It is closed: a
 * schema with any other keyword is refused when the behavior loads, so an
 * author never believes a constraint is enforced when it is not. An object
 * refuses keys that are not in `properties` unless `additionalProperties` is
 * `true`. `title` and `description` label the field in the scenario editor.
 */
export interface ParamsSchema {
  readonly type?:
    "object" | "string" | "number" | "integer" | "boolean" | "array" | "null";
  readonly title?: string;
  readonly description?: string;
  readonly enum?: readonly JsonValue[];
  readonly const?: JsonValue;
  readonly minimum?: number;
  readonly maximum?: number;
  readonly minLength?: number;
  readonly maxLength?: number;
  readonly properties?: { readonly [key: string]: ParamsSchema };
  readonly required?: readonly string[];
  readonly additionalProperties?: boolean;
  readonly items?: ParamsSchema;
  readonly minItems?: number;
  readonly maxItems?: number;
}

/**
 * The knobs of a behavior, as data. `schema` describes them (its root is an
 * object) and `defaults` is what a selector that sets nothing gets. A selector
 * (`--use-behavior`, `cp.behaviors.set`, a `useBehavior` node) sets keys; the
 * engine merges them over `defaults` (shallow, one level), validates the
 * result against `schema` when the behavior is armed and refuses on a
 * mismatch. It never coerces: `"2000"` is not `2000`.
 */
export interface BehaviorParams {
  readonly schema: ParamsSchema;
  readonly defaults: JsonObject;
}

/**
 * How a behavior answers an inbound CSMS CALL. `after` runs once, when the
 * answer has settled on the wire; it is skipped, with a warning, if the
 * answer was not delivered.
 */
export type CallOutcome =
  | {
      response: unknown;
      /** Send `response` without checking it against the action's schema. */
      skipValidation?: boolean;
      after?: () => Promise<void>;
    }
  | {
      error: { code: string; description: string };
      after?: () => Promise<void>;
    }
  | { noResponse: true; after?: () => Promise<void> };

/** An answer that is chosen without running code: `onBusy`. */
export type CallAnswer =
  | { response: unknown; skipValidation?: boolean }
  | { error: { code: string; description: string } }
  | { noResponse: true };

export interface CallBehavior {
  /**
   * `replace`: the handler is the whole answer, the default behavior does not
   * run. `extend`: the handler may call `ctx.defaultBehavior(req)` and wrap it.
   */
  mode: "replace" | "extend";
  /**
   * A deep partial match against the request payload: a key must be present
   * with an equal value, and extra keys are ignored. A value may also be a
   * matcher, `{ "$match": { ... } }`, with the operators of a scenario
   * `switch` case: `{ "$match": { "exists": false } }` matches an absent field,
   * `{ "$match": { "gte": 1 } }` a connector number. A matcher that cannot be
   * evaluated refuses the behavior when it loads.
   */
  match?: Record<string, unknown>;
  /**
   * What a second matching CALL gets while the rule still holds an open
   * exchange. Default: CALLERROR `GenericError`.
   */
  onBusy?: CallAnswer;
  handle(
    req: unknown,
    ctx: BehaviorContext,
  ): CallOutcome | Promise<CallOutcome>;
}

/** A connector's status changed (`from` differs from `to`). */
export interface ConnectorStatusEvent {
  readonly connectorId: number;
  readonly from: string;
  readonly to: string;
}

/**
 * A transaction began or ended on a connector. `transactionId` is the id the
 * connector holds at that moment: `0` on 1.6 while the CSMS has not yet
 * answered StartTransaction.
 */
export interface TransactionEvent {
  readonly connectorId: number;
  readonly transactionId: number | string | null;
  readonly idTag: string | null;
  /** Stop only: the stop reason, when one was recorded. */
  readonly reason?: string;
}

/** The connection to the CSMS came up (`at`: epoch ms on the station's clock). */
export interface ConnectedEvent {
  readonly at: number;
}

/** The connection ended. */
export interface DisconnectedEvent {
  readonly at: number;
  readonly code?: number;
  readonly reason?: string;
}

/**
 * The CSMS answered a station-initiated CALL, an automatic one (Heartbeat,
 * StatusNotification, …) as much as one a behavior or a scenario sent.
 * `payload` is the result, or `{ errorCode, errorDescription }` for an error.
 */
export interface CallResultEvent {
  readonly action: string;
  readonly messageId: string;
  readonly outcome: "result" | "error";
  readonly payload: unknown;
  /**
   * The payload of the CALL this answers, as it was sent (after the
   * `beforeSend` chain): pair an answer with what it answers by this, not by
   * order, e.g. the `connectorId` of the StartTransaction.
   */
  readonly request: unknown;
}

/** The CSMS sent a CALL. Observation only: it cannot change the answer. */
export interface CallReceivedEvent {
  readonly action: string;
  readonly messageId: string;
  readonly payload: unknown;
}

/**
 * Event hooks. The engine calls them after the state change is applied and
 * after the turn that caused it, never inside it; it does not await them. A
 * hook that throws is logged and changes nothing. Several behaviors each get
 * the event, in load order.
 */
export interface BehaviorEvents {
  connectorStatus?(
    event: ConnectorStatusEvent,
    ctx: BehaviorContext,
  ): void | Promise<void>;
  transactionStarted?(
    event: TransactionEvent,
    ctx: BehaviorContext,
  ): void | Promise<void>;
  transactionStopped?(
    event: TransactionEvent,
    ctx: BehaviorContext,
  ): void | Promise<void>;
  connected?(event: ConnectedEvent, ctx: BehaviorContext): void | Promise<void>;
  disconnected?(
    event: DisconnectedEvent,
    ctx: BehaviorContext,
  ): void | Promise<void>;
  callResult?(
    event: CallResultEvent,
    ctx: BehaviorContext,
  ): void | Promise<void>;
  callReceived?(
    event: CallReceivedEvent,
    ctx: BehaviorContext,
  ): void | Promise<void>;
}

/** Returned from a {@link BeforeSend} to put nothing on the wire. */
export interface DropCall {
  readonly drop: true;
}

/**
 * Called, synchronously, for a station-initiated CALL of the action it is
 * registered under, before the CALL is queued. `payload` is a copy. Return
 * the payload to send (changed or not), `{ drop: true }`, or nothing to
 * leave the CALL as it is. A returned promise is refused with a warning and
 * the CALL goes out unchanged, because the order of the chain must not move.
 */
export type BeforeSend = (
  payload: Record<string, unknown>,
  ctx: BehaviorContext,
) => Record<string, unknown> | DropCall | undefined | void;

export interface Behavior {
  api: 1;
  id: string;
  requires?: readonly BehaviorCapability[];
  /** The behavior's knobs; see {@link BehaviorParams}. Read them as `ctx.params`. */
  params?: BehaviorParams;
  /** Keyed by action, in either OCPP version's spelling. */
  onCall?: Record<string, CallBehavior>;
  on?: BehaviorEvents;
  /**
   * Interception of station-initiated CALLs on the OCPP-J paths, keyed by
   * action in either version's spelling. Refused at load on a SOAP station.
   */
  beforeSend?: Record<string, BeforeSend>;
  main?(ctx: BehaviorContext): Promise<void>;
  /**
   * EXPERIMENTAL. Runs when the boot is accepted, after the station state was
   * restored; async positions are not restored. A station that never boots
   * never resumes, and a dormant behavior gets none.
   */
  onResume?(ctx: BehaviorContext): Promise<void>;
}

/**
 * The resolved behavior params of a station, as a read-only projection (#654).
 * An integration contract for diagnostics (#925 `scenario-run.json`): it is
 * plain JSON, holds no engine internals and adds no behavior. Lists are sorted
 * (behaviors by id, owners by key, overrides by param name) so a serialization
 * with sorted object keys is deterministic.
 */
export interface BehaviorParamsProjection {
  readonly schemaVersion: 1;
  readonly behaviors: readonly BehaviorProjection[];
}

/** Who holds a behavior for the length of a scenario run (`useBehavior`). */
export interface BehaviorHolderProjection {
  readonly scenarioId: string;
  readonly connectorId: number;
  readonly nodeId: string;
  /** `disable`: the run answers `Accepted` instead of the behavior. */
  readonly mode: "use" | "disable";
  /** Names of the params this holder set; the values are in `overrides`. */
  readonly paramKeys: readonly string[];
}

/** A param whose effective value is not the behavior's default. */
export interface BehaviorOverrideProjection {
  readonly key: string;
  /** `null` when the behavior declares no default for it. */
  readonly default: JsonValue | null;
  readonly effective: JsonValue;
  /** The layer that decided: the station's selection or a running scenario. */
  readonly source: "selection" | "scenario";
}

export interface BehaviorProjection {
  readonly id: string;
  readonly kind: "default" | "code";
  /** Behaviors carry no version today; reserved, always `null`. */
  readonly version: string | null;
  readonly declaresParams: boolean;
  /**
   * `selected`: the station's configuration chose it (a loaded code behavior,
   * or a built-in with selection params). `armed`: a scenario run holds it
   * now. `active`: it answers CALLs right now (not disabled; a dormant one
   * only while a run holds it). A built-in is active unless a run disables it.
   */
  readonly state: {
    readonly selected: boolean;
    readonly armed: boolean;
    readonly active: boolean;
    readonly disabled: boolean;
  };
  /** Running scenario holders, oldest first. Empty once the runs ended or were cancelled. */
  readonly heldBy: readonly BehaviorHolderProjection[];
  readonly params: {
    readonly defaults: JsonObject;
    /** The station's selection layer, `{}` when none. */
    readonly selection: JsonObject;
    /** What `ctx.params` hands out now. */
    readonly effective: JsonObject;
    readonly overrides: readonly BehaviorOverrideProjection[];
  };
  /**
   * Counts since the behavior was loaded: scenario arms, releases (a run that
   * ended or was cancelled; the two are not told apart) and re-arms (the same
   * node armed again while still held: a restart or a loop).
   */
  readonly history: {
    readonly armed: number;
    readonly released: number;
    readonly rearmed: number;
  };
}

/** A read-only view of one connector. */
export interface ConnectorSnapshot {
  readonly id: number;
  readonly status: string;
  readonly availability: "Operative" | "Inoperative";
  readonly transactionId: number | string | null;
  readonly idTag: string | null;
  /**
   * The connector's resolved operating point now, read-only (#327). Finite
   * numbers only: a quantity with no known limit never appears as `Infinity`.
   * `acceptedW` is 0 unless the connector is `Charging`; `offeredW` is 0 unless a
   * running transaction is `Charging` or `SuspendedEV` (the EVSE is offering).
   */
  readonly power: {
    readonly acceptedW: number;
    readonly offeredW: number;
    /** State of charge in percent, `null` before the first synced tick. */
    readonly soc: number | null;
    /** What binds the offer: `schedule`, `charger`, `vehicle`, `external`
     *  (an external electrical limit, #931), `suspended` or `none`. */
    readonly limitedBy:
      "schedule" | "charger" | "vehicle" | "external" | "suspended" | "none";
  };
  /**
   * OCPP 2.x block I: the tariff text and cost the CSMS sent for the
   * connector's transaction, running or last ended. Absent when there is
   * none (and on 1.6).
   */
  readonly tariffCost?: TariffCostView;
}

/** A read-only view of the station. */
export interface ChargerSnapshot {
  readonly id: string;
  readonly ocppVersion: string;
  readonly status: string;
  readonly connectorIds: readonly number[];
}

export type RandomStream = {
  next(): number;
  int(minInclusive: number, maxInclusive: number): number;
  pick<T>(items: readonly T[]): T;
  uuid(): string;
};

export interface SendOptions {
  /** Do not wait for the CSMS answer. */
  readonly fireAndForget?: boolean;
  /**
   * Also run the CSMS answer through the station's normal response handling
   * (registration, transaction id, authorization cache), as for the station's
   * own message. Off by default for an extra CALL, whose answer is only
   * returned. A BootNotification sent while the station is not registered is
   * the exception: it is the station's registration (a behavior that delays
   * the boot sends it this way), so its answer counts unless this is `false`.
   * Once the station is registered a boot is an extra CALL like any other.
   */
  readonly applyResponse?: boolean;
}

/** Version-neutral station notifications. */
export interface BehaviorNotify {
  firmwareStatus(status: string, opts?: { requestId?: number }): void;
  /** 1.6 Security Whitepaper SignedFirmwareStatusNotification. */
  signedFirmwareStatus(status: string, requestId: number): void;
  logStatus(status: string, opts?: { requestId?: number }): void;
  /** 1.6 DiagnosticsStatusNotification. */
  diagnosticsStatus(status: string): void;
}

export interface BehaviorContext {
  /** Epoch ms on the station's clock. */
  now(): number;
  sleep(ms: number): Promise<void>;
  /**
   * Resolves with the promise's value, or rejects with a timeout error after
   * `ms` on the station's clock.
   */
  until<T>(promise: Promise<T>, opts: { ms: number }): Promise<T>;
  /** A named, seeded stream: the same seed gives the same numbers. */
  random(stream: string): RandomStream;
  /** True once the behavior was unloaded or the station is disposed. */
  readonly stopping: boolean;
  /**
   * User data; must be JSON-serializable, held by the engine. The object is
   * the engine's: change its keys (`ctx.state.count = 1`), never assign
   * `ctx.state` itself (core refuses it).
   */
  readonly state: Record<string, JsonValue>;
  /**
   * The behavior's params: its `defaults` with what the selector set on top,
   * validated against its `schema`. Read-only (deeply frozen) and fixed when
   * the context is made: a CALL's handler and its follow-up see the params
   * the CALL arrived with; a `main` keeps the ones it started with. `{}` for a
   * behavior that declares no params.
   */
  readonly params: Readonly<Record<string, JsonValue>>;
  /** A station-initiated CALL through the normal path; resolves to its result. */
  send(action: string, payload: unknown, opts?: SendOptions): Promise<unknown>;
  /**
   * EXPERIMENTAL. Explicit opt-in for non-compliant traffic, via the raw frame
   * sender: no validation, no `beforeSend`. Needs `raw-frames` in `requires`.
   */
  raw(frame: string): void;
  plugIn(connectorId: number): void;
  unplug(connectorId: number): void;
  authorize(idTag: string): void;
  startCharging(connectorId: number, idTag?: string): void;
  stopCharging(connectorId: number, reason?: string): void;
  /**
   * EXPERIMENTAL. Writes a status without the checks the physical verbs keep.
   * Prefer `plugIn`, `unplug`, `startCharging`, `stopCharging`. Needs `physical`.
   */
  setConnectorStatus(connectorId: number, status: string): void;
  readonly notify: BehaviorNotify;
  /**
   * Only in an `extend` handler: run the default behavior for `req`, register
   * its effect, and return the default response. For an action the station
   * answers itself with no default behavior (GetConfiguration, ...) it runs the
   * station's own handler: a state change happens at the call, its follow-up
   * with the final answer; a promise when the handler is asynchronous.
   */
  defaultBehavior(req: unknown): unknown;
  /**
   * The valid "accepted" response of `action` for this station's OCPP version:
   * `{}` for 1.6 `UpdateFirmware`, `{ status: "Accepted" }` on 2.x. `action`
   * may be spelled as either version spells it. Throws when the action has no
   * such response.
   */
  accepted(action: string): Record<string, unknown>;
  /** Likewise `{ status: "Rejected" }` where the action has that status. */
  rejected(action: string): Record<string, unknown>;
  connector(id: number): ConnectorSnapshot | undefined;
  readonly charger: ChargerSnapshot;
  log(message: string): void;
}
