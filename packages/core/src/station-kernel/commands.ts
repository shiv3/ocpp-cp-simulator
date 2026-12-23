import type {
  CableState,
  EnergyTransfer,
  IdToken,
  StationIdentity,
  TokenStatus,
} from "./document";
import type { ConnectorView } from "./connectorMachine";

/**
 * Everything that can happen to a station, from any side: the physical world
 * (a host, a scenario, a vehicle model), the CSMS (decoded by an adapter) and
 * time (`Tick`). Each carries the instant it happened; the kernel never reads
 * a clock.
 */
export type Command =
  /** The link is up: ask the CSMS to register the station. */
  | { readonly type: "Connect"; readonly at: number }
  | {
      readonly type: "RegistrationResult";
      readonly at: number;
      readonly status: "Accepted" | "Pending" | "Rejected";
      readonly intervalS: number;
    }
  /** Somebody is at the EVSE (no cable yet). */
  | {
      readonly type: "Occupy";
      readonly at: number;
      readonly evseId: number;
      readonly connectorId: number;
    }
  | { readonly type: "Vacate"; readonly at: number; readonly evseId: number }
  | {
      readonly type: "PlugIn";
      readonly at: number;
      readonly evseId: number;
      readonly connectorId: number;
    }
  | { readonly type: "Unplug"; readonly at: number; readonly evseId: number }
  | {
      readonly type: "SetEvReady";
      readonly at: number;
      readonly evseId: number;
      readonly ready: boolean;
    }
  /** Ask the CSMS about a token without starting anything. */
  | { readonly type: "Authorize"; readonly at: number; readonly token: IdToken }
  /** A driver asks to start; `sessionId` is minted by the caller's id source. */
  | {
      readonly type: "RequestStart";
      readonly at: number;
      readonly evseId: number;
      readonly connectorId: number;
      readonly token: IdToken;
      readonly sessionId: string;
    }
  | {
      readonly type: "AuthorizationResult";
      readonly at: number;
      readonly token: IdToken;
      readonly status: TokenStatus;
    }
  /** The CSMS answered the start of a session. */
  | {
      readonly type: "SessionConfirmed";
      readonly at: number;
      readonly sessionId: string;
      readonly tokenStatus: TokenStatus;
    }
  | {
      readonly type: "StopSession";
      readonly at: number;
      readonly evseId: number;
      readonly reason: StopReason;
    }
  | {
      readonly type: "SetEnergyRegister";
      readonly at: number;
      readonly evseId: number;
      readonly energyWh: number;
    }
  | {
      readonly type: "SampleMeter";
      readonly at: number;
      readonly evseId: number;
    }
  /** Report a connector as it is, changed or not (a trigger, a console button). */
  | {
      readonly type: "ReportStatus";
      readonly at: number;
      readonly evseId: number;
      readonly connectorId: number;
    }
  /** Time passed: fire every timer of the document that is due at `at`. */
  | { readonly type: "Tick"; readonly at: number };

export type StopReason = "Local" | "Remote" | "EVDisconnected" | "DeAuthorized";

/** A session as an event carries it: enough to encode any version's message. */
export interface SessionView {
  readonly id: string;
  readonly evseId: number;
  readonly connectorId: number | null;
  readonly token: IdToken | null;
  readonly startedAt: number;
  readonly meterStartWh: number;
  readonly energyTransfer: EnergyTransfer;
  readonly cable: CableState;
}

export interface ConnectorReport {
  readonly evseId: number;
  readonly connectorId: number;
  readonly view: ConnectorView;
}

/**
 * What the kernel says happened. Version neutral and self-contained: an
 * adapter encodes from the event alone (plus its own state), never from a
 * later document. The order of the events of one turn is part of the contract.
 */
export type KernelEvent =
  | {
      readonly type: "RegistrationRequested";
      readonly at: number;
      readonly identity: StationIdentity;
    }
  | {
      readonly type: "Registered";
      readonly at: number;
      readonly stationAvailable: boolean;
      readonly connectors: readonly ConnectorReport[];
    }
  | ({
      readonly type: "ConnectorChanged";
      readonly at: number;
      /** Reported on request: send it even when nothing changed. */
      readonly forced: boolean;
    } & ConnectorReport)
  | {
      readonly type: "AuthorizationRequested";
      readonly at: number;
      readonly token: IdToken;
    }
  | {
      readonly type: "SessionStarted";
      readonly at: number;
      readonly session: SessionView;
    }
  | {
      readonly type: "SessionEnergyChanged";
      readonly at: number;
      readonly session: SessionView;
    }
  | {
      readonly type: "SessionEnded";
      readonly at: number;
      readonly session: SessionView;
      readonly reason: StopReason;
      readonly meterStopWh: number;
    }
  | {
      readonly type: "MeterSampled";
      readonly at: number;
      readonly evseId: number;
      readonly connectorId: number | null;
      readonly sessionId: string | null;
      readonly energyWh: number;
      readonly powerW: number;
    }
  | { readonly type: "HeartbeatDue"; readonly at: number }
  /** A command the current state does not allow; nothing changed. */
  | {
      readonly type: "CommandRejected";
      readonly at: number;
      readonly command: Command["type"];
      readonly reason: string;
    };
