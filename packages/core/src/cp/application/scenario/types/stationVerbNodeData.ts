/**
 * Schema 1.16: the data of the station-verb nodes, each one control-plane
 * operation the station already has (see nodes/stationVerbs.ts).
 */
import type { IdTokenTypeName } from "../../../domain/connector/Transaction";
import type { EVSettings } from "../../../domain/connector/EVSettings";
import type { ModemCommandInput } from "../../../domain/modem/modemCommands";
import type { BaseNodeData } from "./nodeData";

/**
 * EV Ready Node Data (schema 1.16) — the control plane's `ev_ready`: the EV
 * asks for energy (`ready: true`) or stops asking. With a running transaction
 * "not ready" suspends it (SuspendedEV) and "ready" resumes it. Needs a
 * plugged-in cable; the run fails otherwise.
 */
export type EvReadyNodeData = BaseNodeData & {
  ready: boolean;
};

/**
 * Present Token Node Data (schema 1.16) — the control plane's `authorize`: the
 * station sends Authorize.req for `tagId` and handles the answer as it does
 * for a token presented by an operator. It does not start or stop a
 * transaction by itself.
 */
export type PresentTokenNodeData = BaseNodeData & {
  tagId: string;
  /** OCPP 2.x IdToken.type; default ISO14443. Ignored on OCPP 1.6. */
  idTokenType?: IdTokenTypeName;
};

/**
 * Power Cycle Node Data (schema 1.16) — the control plane's `power.loss` with
 * `restoreAfterMs`: the socket vanishes with the transactions kept, and power
 * returns after `restoreAfterMs` of the station clock. The node returns once
 * the power is off; follow it with a `connectionTrigger` for `connected`.
 */
export type PowerCycleNodeData = BaseNodeData & {
  /** Outage length in ms of the station clock, 0 to 604800000 (a week). */
  restoreAfterMs: number;
  /** What happens to the interrupted transactions; default as `power.restore`. */
  transactions?: "resume" | "end";
  /** OCPP 2.1 TxResumptionTimeout in seconds, 0 to 86400. */
  txResumptionTimeoutSeconds?: number;
};

/**
 * Network Fault Node Data (schema 1.16) — the control plane's
 * `network_sim.disconnect.trigger`: fire the `manual-disconnect` rule `ruleId`
 * of the station's network simulation. `action` has one value today; it is
 * there so that applying and clearing a layer of rules can be added later.
 */
export type NetworkFaultNodeData = BaseNodeData & {
  action: "trigger";
  /** Id of a `manual-disconnect` rule of the station's network simulation. */
  ruleId: string;
};

/**
 * Modem Node Data (schema 1.16) — the control plane's `modem.command`: one
 * lifecycle command on the cellular modem (insert, remove or replace the SIM,
 * suspend or activate the subscription, the network interface, the
 * reporting policy). A refused command fails the run with its code.
 */
export type ModemNodeData = BaseNodeData &
  Pick<ModemCommandInput, keyof ModemCommandInput>;

/**
 * Set Vehicle Node Data (schema 1.16) — the control plane's `set_ev_settings`
 * from inside the run: `settings` is merged onto the connector's EV settings
 * exactly like the scenario's top-level `evSettings`, and released with them
 * when the run ends.
 */
export type SetVehicleNodeData = BaseNodeData & {
  /** The fields of the scenario's top-level `evSettings`. */
  settings: Partial<EVSettings>;
};
