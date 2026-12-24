/**
 * The cellular modem and its SIM card as state
 * (docs/analyses/station-core.md, slice `modem`): what is physically there (a
 * modem or none, the card in the slot, the selected interface, what the
 * BootNotification reports of the card) and the count of cards made so far.
 * Plain JSON, present only for a station that has a modem model at all. It is
 * also the document `ModemRepository` stores (with a version field). Every
 * change is a pure function from the slice to the next one; a refused one
 * returns its error code and leaves the state as it was.
 *
 * Nothing in this directory may import anything outside it.
 */

export type NetworkInterface = "ethernet" | "wifi" | "cellular";
export const NETWORK_INTERFACES: readonly NetworkInterface[] = [
  "ethernet",
  "wifi",
  "cellular",
];

/** A removed card is "no card", never a suspended one. */
export type SubscriptionState = "active" | "suspended";

/** Longest ICCID / IMSI OCPP can carry (BootNotification `maxLength: 20`). */
export const SIM_IDENTIFIER_MAX_LENGTH = 20;
export const OPERATOR_MAX_LENGTH = 64;
const LABEL = /^[\x21-\x7e][\x20-\x7e]*$/;

/**
 * The fields of a card that are subscriber identifiers: read surfaces show
 * them masked (`maskSimIdentifier`), and a snapshot leaves them out by default.
 */
export const SECRET_SIM_FIELDS = ["iccid", "imsi"] as const;

export interface SimCard {
  /** Simulator-owned identity; stable for the card's life, unique per insertion. */
  readonly simId: string;
  readonly iccid?: string;
  readonly imsi?: string;
  readonly operator?: string;
  readonly subscription: SubscriptionState;
}

/** What a caller supplies to insert or replace a card. */
export interface SimCardInit {
  readonly iccid?: string;
  readonly imsi?: string;
  readonly operator?: string;
  /** Default `active`. */
  readonly subscription?: SubscriptionState;
}

/** What the BootNotification reports of the installed SIM. */
export type SimReportingPolicy = "none" | "iccid" | "iccid-and-imsi";
export const SIM_REPORTING_POLICIES: readonly SimReportingPolicy[] = [
  "none",
  "iccid",
  "iccid-and-imsi",
];
/** Default when a modem model is configured: report what the card carries. */
export const DEFAULT_SIM_REPORTING: SimReportingPolicy = "iccid-and-imsi";

/** Initial modem configuration (`modem` in the charge point's init). */
export interface ModemConfig {
  /** Default `true`. `false`: the station has no cellular modem at all. */
  readonly present?: boolean;
  /** Default `ethernet`: a SIM never disconnects a station on its own. */
  readonly networkInterface?: NetworkInterface;
  /** The card in the slot at start; absent or `null`: an empty slot. */
  readonly sim?: SimCardInit | null;
  readonly reporting?: SimReportingPolicy;
}

export type ModemErrorCode =
  | "modem_absent"
  | "slot_occupied"
  | "slot_empty"
  | "already_suspended"
  | "already_active"
  | "invalid_sim"
  | "invalid_network_interface"
  | "invalid_reporting_policy";

export interface ModemState {
  readonly present: boolean;
  readonly networkInterface: NetworkInterface;
  readonly reporting: SimReportingPolicy;
  readonly sim: SimCard | null;
  /** Cards made so far: the next `simId` suffix. */
  readonly seq: number;
}

/** A refused change. */
export interface ModemRefusal {
  readonly error: ModemErrorCode;
  readonly message: string;
}

/** An accepted change: the next state and the card concerned. */
export interface ModemChanged {
  readonly next: ModemState;
  readonly sim: SimCard;
  readonly previous?: SimCard;
}

export function isReporting(value: unknown): value is SimReportingPolicy {
  return (
    typeof value === "string" &&
    (SIM_REPORTING_POLICIES as readonly string[]).includes(value)
  );
}

export function isInterface(value: unknown): value is NetworkInterface {
  return (
    typeof value === "string" &&
    (NETWORK_INTERFACES as readonly string[]).includes(value)
  );
}

/** Why `init` is not a usable card, or `null`. Shared by config and RPC checks. */
export function simCardInitProblem(init: unknown): string | null {
  if (typeof init !== "object" || init === null || Array.isArray(init)) {
    return "sim must be an object";
  }
  const sim = init as Record<string, unknown>;
  for (const key of Object.keys(sim)) {
    if (!["iccid", "imsi", "operator", "subscription"].includes(key)) {
      return `sim.${key}: unknown field`;
    }
  }
  for (const key of ["iccid", "imsi"] as const) {
    const value = sim[key];
    if (value === undefined) continue;
    if (
      typeof value !== "string" ||
      value.length < 1 ||
      value.length > SIM_IDENTIFIER_MAX_LENGTH ||
      !/^[\x21-\x7e]+$/.test(value)
    ) {
      return `sim.${key} must be 1-${SIM_IDENTIFIER_MAX_LENGTH} printable characters without spaces`;
    }
  }
  const operator = sim.operator;
  if (
    operator !== undefined &&
    (typeof operator !== "string" ||
      operator.length > OPERATOR_MAX_LENGTH ||
      !LABEL.test(operator))
  ) {
    return `sim.operator must be 1-${OPERATOR_MAX_LENGTH} printable characters`;
  }
  const subscription = sim.subscription;
  if (
    subscription !== undefined &&
    subscription !== "active" &&
    subscription !== "suspended"
  ) {
    return "sim.subscription must be active or suspended";
  }
  return null;
}

/** Why `config` is not a usable modem configuration, or `null`. */
export function modemConfigProblem(config: unknown): string | null {
  if (typeof config !== "object" || config === null || Array.isArray(config)) {
    return "modem must be an object";
  }
  const c = config as Record<string, unknown>;
  for (const key of Object.keys(c)) {
    if (!["present", "networkInterface", "sim", "reporting"].includes(key)) {
      return `modem.${key}: unknown field`;
    }
  }
  if (c.present !== undefined && typeof c.present !== "boolean") {
    return "modem.present must be a boolean";
  }
  if (c.networkInterface !== undefined && !isInterface(c.networkInterface)) {
    return "modem.networkInterface must be ethernet, wifi or cellular";
  }
  if (c.reporting !== undefined && !isReporting(c.reporting)) {
    return "modem.reporting must be none, iccid or iccid-and-imsi";
  }
  if (c.sim !== undefined && c.sim !== null) {
    const problem = simCardInitProblem(c.sim);
    if (problem) return problem;
    if (c.present === false) return "modem.sim needs a modem (present: true)";
  }
  return null;
}

/** A new card of station `cpId` from `init` (already checked), and the state
 *  that counts it. */
function makeCard(
  state: ModemState,
  cpId: string,
  init: SimCardInit,
): { readonly state: ModemState; readonly card: SimCard } | ModemRefusal {
  const problem = simCardInitProblem(init);
  if (problem) return { error: "invalid_sim", message: problem };
  const seq = state.seq + 1;
  return {
    state: { ...state, seq },
    card: {
      simId: `${cpId}-sim-${seq}`,
      ...(init.iccid !== undefined ? { iccid: init.iccid } : {}),
      ...(init.imsi !== undefined ? { imsi: init.imsi } : {}),
      ...(init.operator !== undefined ? { operator: init.operator } : {}),
      subscription: init.subscription ?? "active",
    },
  };
}

/** The state of a station with no stored modem: `config` is checked. */
export function initialModem(
  cpId: string,
  config: ModemConfig,
): ModemState | ModemRefusal {
  const problem = modemConfigProblem(config);
  if (problem) return { error: "invalid_sim", message: problem };
  const base: ModemState = {
    present: config.present ?? true,
    networkInterface: config.networkInterface ?? "ethernet",
    reporting: config.reporting ?? DEFAULT_SIM_REPORTING,
    sim: null,
    seq: 0,
  };
  if (!config.sim) return base;
  const made = makeCard(base, cpId, config.sim);
  if ("error" in made) return made;
  return { ...made.state, sim: made.card };
}

const NO_MODEM: ModemRefusal = {
  error: "modem_absent",
  message: "The station has no cellular modem",
};
const NO_CARD: ModemRefusal = {
  error: "slot_empty",
  message: "The SIM slot is empty",
};

export function insertSim(
  state: ModemState,
  cpId: string,
  init: SimCardInit,
): ModemChanged | ModemRefusal {
  if (!state.present) return NO_MODEM;
  if (state.sim) {
    return { error: "slot_occupied", message: "The SIM slot is occupied" };
  }
  const made = makeCard(state, cpId, init);
  if ("error" in made) return made;
  return { next: { ...made.state, sim: made.card }, sim: made.card };
}

export function removeSim(state: ModemState): ModemChanged | ModemRefusal {
  if (!state.present) return NO_MODEM;
  if (!state.sim) return NO_CARD;
  return { next: { ...state, sim: null }, sim: state.sim };
}

/** Swap the card for a new one (new `simId`); the slot must be occupied. */
export function replaceSim(
  state: ModemState,
  cpId: string,
  init: SimCardInit,
): ModemChanged | ModemRefusal {
  if (!state.present) return NO_MODEM;
  if (!state.sim) return NO_CARD;
  const made = makeCard(state, cpId, init);
  if ("error" in made) return made;
  return {
    next: { ...made.state, sim: made.card },
    sim: made.card,
    previous: state.sim,
  };
}

/** The card stays in the slot with the same identifiers. */
export function setSubscription(
  state: ModemState,
  subscription: SubscriptionState,
): ModemChanged | ModemRefusal {
  if (!state.present) return NO_MODEM;
  if (!state.sim) return NO_CARD;
  if (state.sim.subscription === subscription) {
    return subscription === "suspended"
      ? {
          error: "already_suspended",
          message: "The subscription is already suspended",
        }
      : {
          error: "already_active",
          message: "The subscription is already active",
        };
  }
  const sim = { ...state.sim, subscription };
  return { next: { ...state, sim }, sim };
}

/** The state with `networkInterface` selected; the same state when it already
 *  was, a refusal when it is not an interface. */
export function selectInterface(
  state: ModemState,
  networkInterface: NetworkInterface,
): ModemState | ModemRefusal {
  if (!isInterface(networkInterface)) {
    return {
      error: "invalid_network_interface",
      message: "networkInterface must be ethernet, wifi or cellular",
    };
  }
  return networkInterface === state.networkInterface
    ? state
    : { ...state, networkInterface };
}

export function selectReporting(
  state: ModemState,
  reporting: SimReportingPolicy,
): ModemState | ModemRefusal {
  if (!isReporting(reporting)) {
    return {
      error: "invalid_reporting_policy",
      message: "reporting must be none, iccid or iccid-and-imsi",
    };
  }
  return reporting === state.reporting ? state : { ...state, reporting };
}

/** `value` as a modem state when it is one (what a stored document holds),
 *  else `null`. */
export function readModemState(value: unknown): ModemState | null {
  if (typeof value !== "object" || value === null) return null;
  const v = value as Partial<ModemState>;
  if (
    typeof v.present !== "boolean" ||
    !isInterface(v.networkInterface) ||
    typeof v.seq !== "number"
  ) {
    return null;
  }
  const sim = v.sim ?? null;
  if (
    sim !== null &&
    (typeof sim.simId !== "string" ||
      (sim.subscription !== "active" && sim.subscription !== "suspended"))
  ) {
    return null;
  }
  return {
    present: v.present,
    networkInterface: v.networkInterface,
    reporting: isReporting(v.reporting) ? v.reporting : DEFAULT_SIM_REPORTING,
    sim,
    seq: v.seq,
  };
}
