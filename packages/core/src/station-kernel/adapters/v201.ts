import {
  field,
  flatKey,
  iso,
  type Decoded,
  type Encoded,
  type Json,
  type ProtocolAdapter,
  type WireCall,
  type WireRequest,
} from "../adapter";
import type { Command, KernelEvent, SessionView } from "../commands";
import { connectorPhaseOf, type ConnectorView } from "../connectorMachine";
import type { StationDocument, TokenStatus } from "../document";
import { project16Status } from "./status16";

/**
 * OCPP 2.0.1, the part a session needs: BootNotification, StatusNotification,
 * Authorize, TransactionEvent (Started, Updated, Ended), MeterValues,
 * Heartbeat, and from the CSMS RequestStartTransaction,
 * RequestStopTransaction and ChangeAvailability.
 */

export type Status201 =
  "Available" | "Occupied" | "Reserved" | "Unavailable" | "Faulted";

/** OCPP 2.x ConnectorStatus, from the neutral view. A connector whose sibling
 *  is in use stays Available: the CSMS knows the EVSE (2.0.1 G01, remark). */
export function project201Status(view: ConnectorView): Status201 {
  switch (connectorPhaseOf(view)) {
    case "faulted":
      return "Faulted";
    case "unavailable":
      return "Unavailable";
    case "inSession":
    case "finishing":
    case "occupied":
      return "Occupied";
    case "blocked":
    case "free":
      return "Available";
  }
}

/** OCPP 2.x chargingState of a session. */
export function chargingStateOf(session: SessionView): string {
  switch (session.energyTransfer) {
    case "charging":
      return "Charging";
    case "suspendedEV":
      return "SuspendedEV";
    case "suspendedEVSE":
      return "SuspendedEVSE";
    case "idle":
      return session.cable === "plugged" ? "EVConnected" : "Idle";
  }
}

export interface State201 {
  /** Last ConnectorStatus sent, by `evseId:connectorId`. */
  readonly sent: { readonly [key: string]: string };
  /** Compatibility only (see `legacyStatusCadence`): the 1.6 status the
   *  current implementation would hold for the connector. */
  readonly sent16: { readonly [key: string]: string };
  /** Next seqNo per session id. */
  readonly seqNo: { readonly [sessionId: string]: number };
  readonly [key: string]: Json;
}

export interface Adapter201Options {
  /**
   * Send a StatusNotification whenever the OCPP 1.6 status of the connector
   * would change, as the current implementation does (it drives 2.x from a
   * 1.6 status): after a session this repeats `Occupied` before `Available`.
   * Off, a notification is sent only when the 2.x status itself changes.
   */
  readonly legacyStatusCadence: boolean;
}

const idTokenOf = (token: SessionView["token"]): Json => ({
  idToken: token?.value ?? "",
  type: token?.kind ?? "ISO14443",
});

const tokenStatusOf = (payload: Json): TokenStatus | undefined =>
  field(payload, "idTokenInfo", "status") as TokenStatus | undefined;

function statusOf(
  state: State201,
  options: Adapter201Options,
  at: number,
  evseId: number,
  connectorId: number,
  view: ConnectorView,
  forced: boolean,
): Encoded<State201> {
  const key = flatKey(evseId, connectorId);
  const status = project201Status(view);
  const status16 = project16Status(view);
  const changed = options.legacyStatusCadence
    ? state.sent16[key] !== status16
    : state.sent[key] !== status;
  const next: State201 = {
    ...state,
    sent: { ...state.sent, [key]: status },
    sent16: { ...state.sent16, [key]: status16 },
  };
  if (!forced && !changed) return { state: next, calls: [] };
  return {
    state: next,
    calls: [
      {
        action: "StatusNotification",
        payload: {
          timestamp: iso(at),
          connectorStatus: status,
          evseId,
          connectorId,
        },
      },
    ],
  };
}

function transactionEvent(
  state: State201,
  eventType: "Started" | "Updated" | "Ended",
  at: number,
  triggerReason: string,
  session: SessionView,
  transactionInfo: { readonly [key: string]: Json },
  meterValue: Json | undefined,
): Encoded<State201> {
  const seqNo = state.seqNo[session.id] ?? 0;
  const { [session.id]: _last, ...others } = state.seqNo;
  return {
    state: {
      ...state,
      seqNo:
        eventType === "Ended" ? others : { ...others, [session.id]: seqNo + 1 },
    },
    calls: [
      {
        action: "TransactionEvent",
        payload: {
          eventType,
          timestamp: iso(at),
          triggerReason,
          seqNo,
          transactionInfo: { transactionId: session.id, ...transactionInfo },
          ...(eventType === "Updated"
            ? {}
            : { idToken: idTokenOf(session.token) }),
          evse: {
            id: session.evseId,
            ...(session.connectorId === null
              ? {}
              : { connectorId: session.connectorId }),
          },
          ...(meterValue === undefined ? {} : { meterValue }),
        },
        ref: { sessionId: session.id, eventType },
      },
    ],
  };
}

/** The register reading a Started / Ended event carries, in kWh. */
const registerReading = (
  at: number,
  energyWh: number,
  context: string,
): Json => [
  {
    timestamp: iso(at),
    sampledValue: [
      {
        value: energyWh / 1000,
        measurand: "Energy.Active.Import.Register",
        context,
        unitOfMeasure: { unit: "kWh" },
      },
    ],
  },
];

const sample201 = (value: number, measurand: string, unit: string): Json => ({
  value,
  measurand,
  unitOfMeasure: { unit },
  context: "Sample.Periodic",
});

export function createAdapter201(
  options: Adapter201Options = { legacyStatusCadence: false },
): ProtocolAdapter<State201> {
  return {
    version: "2.0.1",
    defaultPolicy: {
      authorizeBeforeStart: true,
      sessionImpliesCable: false,
      energyRequiresStartConfirmation: false,
      autoVacateAfterSession: true,
      effectsBeforeAnswer: false,
    },

    init(_doc: StationDocument): State201 {
      return { sent: {}, sent16: {}, seqNo: {} };
    },

    encode(state: State201, event: KernelEvent): Encoded<State201> {
      switch (event.type) {
        case "RegistrationRequested":
          return {
            state,
            calls: [
              {
                action: "BootNotification",
                payload: {
                  reason: "PowerUp",
                  chargingStation: {
                    model: event.identity.model,
                    vendorName: event.identity.vendor,
                    serialNumber: event.identity.serialNumber,
                    firmwareVersion: event.identity.firmwareVersion,
                  },
                },
              },
            ],
          };
        case "Registered": {
          // EVSE 0 is not a connector: 2.x reports connectors only.
          let next = state;
          const calls: WireCall[] = [];
          for (const c of event.connectors) {
            const one = statusOf(
              next,
              options,
              event.at,
              c.evseId,
              c.connectorId,
              c.view,
              true,
            );
            next = one.state;
            calls.push(...one.calls);
          }
          return { state: next, calls };
        }
        case "ConnectorChanged":
          return statusOf(
            state,
            options,
            event.at,
            event.evseId,
            event.connectorId,
            event.view,
            event.forced,
          );
        case "AuthorizationRequested":
          return {
            state,
            calls: [
              {
                action: "Authorize",
                payload: { idToken: idTokenOf(event.token) },
                ref: { token: event.token.value, kind: event.token.kind },
              },
            ],
          };
        case "SessionStarted":
          return transactionEvent(
            state,
            "Started",
            event.at,
            event.session.startTrigger,
            event.session,
            {
              chargingState: chargingStateOf(event.session),
              ...(event.session.remoteStartId === null
                ? {}
                : { remoteStartId: event.session.remoteStartId }),
            },
            registerReading(
              event.at,
              event.session.meterStartWh,
              "Transaction.Begin",
            ),
          );
        case "SessionEnergyChanged":
          return transactionEvent(
            state,
            "Updated",
            event.at,
            "ChargingStateChanged",
            event.session,
            { chargingState: chargingStateOf(event.session) },
            undefined,
          );
        case "SessionEnded":
          return transactionEvent(
            state,
            "Ended",
            event.at,
            event.reason === "Local" ? "StopAuthorized" : "RemoteStop",
            event.session,
            { stoppedReason: event.reason },
            registerReading(event.at, event.meterStopWh, "Transaction.End"),
          );
        case "MeterSampled":
          return {
            state,
            calls: [
              {
                action: "MeterValues",
                payload: {
                  evseId: event.evseId,
                  meterValue: [
                    {
                      timestamp: iso(event.at),
                      sampledValue: [
                        sample201(
                          event.energyWh,
                          "Energy.Active.Import.Register",
                          "Wh",
                        ),
                        sample201(event.powerW, "Power.Active.Import", "W"),
                      ],
                    },
                  ],
                },
              },
            ],
          };
        case "HeartbeatDue":
          return { state, calls: [{ action: "Heartbeat", payload: {} }] };
        case "RequestAnswered":
          return {
            state,
            calls: [],
            answers: [
              { answerTo: event.requestId, payload: { status: event.outcome } },
            ],
          };
        // 2.x reports connectors only; the kernel reports each of them.
        case "StationAvailabilityChanged":
        case "CommandRejected":
          return { state, calls: [] };
      }
    },

    decodeResult(
      state: State201,
      call: WireCall,
      payload: Json,
      at: number,
    ): Decoded<State201> {
      const commands: Command[] = [];
      switch (call.action) {
        case "BootNotification":
          commands.push({
            type: "RegistrationResult",
            at,
            status:
              (field(payload, "status") as
                "Accepted" | "Pending" | "Rejected" | undefined) ?? "Rejected",
            intervalS: Number(field(payload, "interval") ?? 0),
          });
          break;
        case "Authorize":
          commands.push({
            type: "AuthorizationResult",
            at,
            token: {
              value: String(field(call.ref ?? null, "token")),
              kind: String(field(call.ref ?? null, "kind")),
            },
            status: tokenStatusOf(payload) ?? "Invalid",
          });
          break;
        case "TransactionEvent": {
          // A response without idTokenInfo says nothing about the token.
          const status = tokenStatusOf(payload);
          if (field(call.ref ?? null, "eventType") === "Started" && status) {
            commands.push({
              type: "SessionConfirmed",
              at,
              sessionId: String(field(call.ref ?? null, "sessionId")),
              tokenStatus: status,
            });
          }
          break;
        }
      }
      return { state, commands };
    },

    decodeCall(
      state: State201,
      request: WireRequest,
      at: number,
      freshId: string,
    ): Decoded<State201> {
      const { id: requestId, payload } = request;
      switch (request.action) {
        case "RequestStartTransaction":
          // Without an EVSE the first one is asked; choosing a free one is
          // the kernel's part and not in the prototype.
          return {
            state,
            commands: [
              {
                type: "RemoteStartRequested",
                at,
                requestId,
                evseId: Number(field(payload, "evseId") ?? 1),
                connectorId: null,
                token: {
                  value: String(field(payload, "idToken", "idToken")),
                  kind: String(field(payload, "idToken", "type")),
                },
                remoteStartId: Number(field(payload, "remoteStartId")),
                sessionId: freshId,
              },
            ],
          };
        case "RequestStopTransaction": {
          // The session id is the transaction id; a session of ours has a
          // seqNo, anything else the CSMS names is not ours.
          const id = String(field(payload, "transactionId"));
          return {
            state,
            commands: [
              {
                type: "RemoteStopRequested",
                at,
                requestId,
                sessionId: id in state.seqNo ? id : null,
              },
            ],
          };
        }
        case "ChangeAvailability": {
          const evseId = field(payload, "evse", "id");
          const connectorId = field(payload, "evse", "connectorId");
          return {
            state,
            commands: [
              {
                type: "SetAvailability",
                at,
                requestId,
                scope: {
                  evseId: typeof evseId === "number" ? evseId : null,
                  connectorId:
                    typeof connectorId === "number" ? connectorId : null,
                },
                availability:
                  field(payload, "operationalStatus") === "Operative"
                    ? "operative"
                    : "inoperative",
              },
            ],
          };
        }
        default:
          return { state, commands: [] };
      }
    },
  };
}
