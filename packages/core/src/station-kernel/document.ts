/**
 * Design prototype, not wired into anything: the version-neutral station
 * document. A station is one plain JSON value; no field holds an OCPP 1.6 or
 * 2.x wire value. Each OCPP version is a projection of this document, made by
 * a protocol adapter (`adapter.ts`).
 *
 * What the document stores are physical and commercial facts (a cable is
 * plugged, a session is open, energy flows). A "connector status" is not
 * stored: it is derived (`connectorMachine.ts`, `adapters/*`).
 */

/** Bumped when the shape changes; `migrateStationDocument` brings old ones up. */
export const STATION_DOCUMENT_SCHEMA = 1;

export type Availability = "operative" | "inoperative";
export type CableState = "unplugged" | "plugged";
/** What the energy path of an open session does. */
export type EnergyTransfer =
  "idle" | "charging" | "suspendedEV" | "suspendedEVSE";
export type RegistrationPhase =
  "offline" | "requested" | "pending" | "accepted" | "rejected";
export type TokenStatus = "Accepted" | "Blocked" | "Expired" | "Invalid";

export interface IdToken {
  readonly value: string;
  /** Free text here; the 2.x adapter maps it to `IdTokenEnumType`. */
  readonly kind: string;
}

export interface StationIdentity {
  readonly vendor: string;
  readonly model: string;
  readonly serialNumber: string;
  readonly firmwareVersion: string;
  readonly chargeBoxSerialNumber: string;
  readonly meterSerialNumber: string;
  readonly meterType: string;
  readonly iccid: string;
  readonly imsi: string;
}

export interface ConnectorState {
  /** Id inside its EVSE, 1..n. */
  readonly id: number;
  readonly availability: Availability;
  readonly cable: CableState;
  readonly faulted: boolean;
}

export interface EvseState {
  readonly id: number;
  readonly availability: Availability;
  readonly connectors: Readonly<Record<string, ConnectorState>>;
  /**
   * The connector of this EVSE that is in use (a presence, a cable or a
   * session is on it). While it is set no other connector of the EVSE can be
   * used: one EVSE delivers to one EV at a time.
   */
  readonly activeConnectorId: number | null;
  /** Somebody is at the EVSE without a cable (bay sensor, a presented tag). */
  readonly occupied: boolean;
  /** A session ended here and the EVSE has not been left yet. */
  readonly finishing: boolean;
  readonly sessionId: string | null;
  /** A start that waits for its authorization; re-checked when it arrives. */
  readonly pendingStart: PendingStart | null;
  readonly ev: { readonly ready: boolean; readonly maxPowerW: number };
  readonly meter: { readonly energyWh: number };
}

export interface PendingStart {
  readonly sessionId: string;
  readonly connectorId: number;
  readonly token: IdToken;
}

export interface SessionState {
  /** Minted by the station; the 2.x transaction id, and the key 1.6 maps its
   *  CSMS-assigned id from (in the adapter's own state). */
  readonly id: string;
  readonly evseId: number;
  /** A session belongs to an EVSE; the connector may not be known yet. */
  readonly connectorId: number | null;
  readonly token: IdToken | null;
  readonly startedAt: number;
  readonly meterStartWh: number;
  /** The CSMS answered the start (StartTransaction.conf, Started response). */
  readonly confirmed: boolean;
  readonly energyTransfer: EnergyTransfer;
}

/**
 * Rules that differ between stations, kept as data so the reducer stays a
 * function of (document, command). A protocol adapter proposes the defaults of
 * its version; a station configuration may override them.
 */
export interface StationPolicy {
  /** Ask the CSMS before a local start (the simulator's
   *  `AuthorizeBeforeLocalStart`). */
  readonly authorizeBeforeStart: boolean;
  /** A session implies a cable (OCPP 1.6 has no session without one). */
  readonly sessionImpliesCable: boolean;
  /** Energy flows only once the CSMS confirmed the start (OCPP 1.6). */
  readonly energyRequiresStartConfirmation: boolean;
  /** The EVSE is left by itself when its session ends (the simulator's
   *  `autoResetToAvailable`). */
  readonly autoVacateAfterSession: boolean;
}

export interface StationDocument {
  readonly schema: typeof STATION_DOCUMENT_SCHEMA;
  /** Counts reducer turns; a snapshot and the events after it line up by it. */
  readonly rev: number;
  readonly identity: StationIdentity;
  readonly policy: StationPolicy;
  readonly availability: Availability;
  readonly registration: {
    readonly phase: RegistrationPhase;
    readonly heartbeatIntervalS: number;
  };
  readonly evses: Readonly<Record<string, EvseState>>;
  readonly sessions: Readonly<Record<string, SessionState>>;
  /**
   * Timers are state: a name and the instant it is due. The runtime keeps one
   * scheduler for all stations and dispatches `Tick`; nothing here holds a
   * platform timer, so a snapshot restores every deadline.
   */
  readonly timers: Readonly<Record<string, number>>;
}

export interface StationSpec {
  readonly identity?: Partial<StationIdentity>;
  /** Connector count per EVSE, in EVSE order: `[1, 1]` is two EVSEs with one
   *  connector each, `[2]` one EVSE with two connectors. */
  readonly evses: readonly number[];
  readonly policy: StationPolicy;
}

const DEFAULT_IDENTITY: StationIdentity = {
  vendor: "Vendor",
  model: "Model",
  serialNumber: "123456",
  firmwareVersion: "1.0",
  chargeBoxSerialNumber: "123456",
  meterSerialNumber: "123456",
  meterType: "",
  iccid: "",
  imsi: "",
};

export function createStationDocument(spec: StationSpec): StationDocument {
  const evses: Record<string, EvseState> = {};
  spec.evses.forEach((connectorCount, index) => {
    const connectors: Record<string, ConnectorState> = {};
    for (let c = 1; c <= connectorCount; c++) {
      connectors[c] = {
        id: c,
        availability: "operative",
        cable: "unplugged",
        faulted: false,
      };
    }
    evses[index + 1] = {
      id: index + 1,
      availability: "operative",
      connectors,
      activeConnectorId: null,
      occupied: false,
      finishing: false,
      sessionId: null,
      pendingStart: null,
      ev: { ready: true, maxPowerW: 150_000 },
      meter: { energyWh: 0 },
    };
  });
  return {
    schema: STATION_DOCUMENT_SCHEMA,
    rev: 0,
    identity: { ...DEFAULT_IDENTITY, ...spec.identity },
    policy: spec.policy,
    availability: "operative",
    registration: { phase: "offline", heartbeatIntervalS: 0 },
    evses,
    sessions: {},
    timers: {},
  };
}

/**
 * Bring a stored document to the current schema. There is one schema so far;
 * the function exists so that the call sites and the refusal of a newer
 * document are in place from the first version.
 */
export function migrateStationDocument(value: unknown): StationDocument {
  const doc = value as Partial<StationDocument> | null;
  if (!doc || typeof doc !== "object" || typeof doc.schema !== "number") {
    throw new TypeError("not a station document");
  }
  if (doc.schema > STATION_DOCUMENT_SCHEMA) {
    throw new RangeError(
      `station document schema ${doc.schema} is newer than ${STATION_DOCUMENT_SCHEMA}`,
    );
  }
  return doc as StationDocument;
}

/** EVSE and connector ids in their canonical order. */
export function connectorRefs(
  doc: StationDocument,
): Array<{ evseId: number; connectorId: number }> {
  const refs: Array<{ evseId: number; connectorId: number }> = [];
  for (const evse of Object.values(doc.evses).sort((a, b) => a.id - b.id)) {
    for (const connector of Object.values(evse.connectors).sort(
      (a, b) => a.id - b.id,
    )) {
      refs.push({ evseId: evse.id, connectorId: connector.id });
    }
  }
  return refs;
}
