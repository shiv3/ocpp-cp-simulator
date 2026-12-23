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
import type { Command, KernelEvent } from "../commands";
import type { ConnectorView } from "../connectorMachine";
import {
  connectorRefs,
  type StationDocument,
  type TokenStatus,
} from "../document";
import { project16Status } from "./status16";

/**
 * OCPP 1.6J, the part a session needs: BootNotification, StatusNotification,
 * Authorize, StartTransaction, MeterValues, StopTransaction, Heartbeat, and
 * from the CSMS RemoteStartTransaction, RemoteStopTransaction and
 * ChangeAvailability.
 */

export interface State16 {
  /** 1.6 connector id by `evseId:connectorId` (1.6 ids are flat). */
  readonly flat: { readonly [key: string]: number };
  /** Last status sent per 1.6 connector id. */
  readonly sent: { readonly [connectorId: string]: string };
  /** The CSMS-assigned transaction id by session id, once it is known. */
  readonly transactionIds: { readonly [sessionId: string]: number };
  readonly [key: string]: Json;
}

const statusCall = (connectorId: number, status: string): WireCall => ({
  action: "StatusNotification",
  payload: { connectorId, errorCode: "NoError", status },
});

function statusOf(
  state: State16,
  evseId: number,
  connectorId: number,
  view: ConnectorView,
  forced: boolean,
): Encoded<State16> {
  const id = state.flat[flatKey(evseId, connectorId)];
  const status = project16Status(view);
  if (!forced && state.sent[id] === status) return { state, calls: [] };
  return {
    state: { ...state, sent: { ...state.sent, [id]: status } },
    calls: [statusCall(id, status)],
  };
}

const tokenStatusOf = (payload: Json): TokenStatus =>
  (field(payload, "idTagInfo", "status") as TokenStatus | undefined) ??
  "Invalid";

export const adapter16: ProtocolAdapter<State16> = {
  version: "1.6",
  defaultPolicy: {
    authorizeBeforeStart: true,
    sessionImpliesCable: true,
    energyRequiresStartConfirmation: true,
    autoVacateAfterSession: true,
    effectsBeforeAnswer: true,
  },

  init(doc: StationDocument): State16 {
    const flat: Record<string, number> = {};
    connectorRefs(doc).forEach((ref, index) => {
      flat[flatKey(ref.evseId, ref.connectorId)] = index + 1;
    });
    return { flat, sent: {}, transactionIds: {} };
  },

  encode(state: State16, event: KernelEvent): Encoded<State16> {
    switch (event.type) {
      case "RegistrationRequested":
        return {
          state,
          calls: [
            {
              action: "BootNotification",
              payload: {
                chargeBoxSerialNumber: event.identity.chargeBoxSerialNumber,
                chargePointModel: event.identity.model,
                chargePointSerialNumber: event.identity.serialNumber,
                chargePointVendor: event.identity.vendor,
                firmwareVersion: event.identity.firmwareVersion,
                iccid: event.identity.iccid,
                imsi: event.identity.imsi,
                meterSerialNumber: event.identity.meterSerialNumber,
                meterType: event.identity.meterType,
              },
            },
          ],
        };
      case "Registered": {
        // Connector 0 is the station itself: Available, Unavailable or Faulted.
        const station = event.stationAvailable ? "Available" : "Unavailable";
        let next: State16 = {
          ...state,
          sent: { ...state.sent, 0: station },
        };
        const calls = [statusCall(0, station)];
        for (const c of event.connectors) {
          const one = statusOf(next, c.evseId, c.connectorId, c.view, true);
          next = one.state;
          calls.push(...one.calls);
        }
        return { state: next, calls };
      }
      case "ConnectorChanged":
        return statusOf(
          state,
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
              payload: { idTag: event.token.value },
              ref: { token: event.token.value, kind: event.token.kind },
            },
          ],
        };
      case "SessionStarted": {
        const s = event.session;
        return {
          state,
          calls: [
            {
              action: "StartTransaction",
              payload: {
                connectorId: state.flat[flatKey(s.evseId, s.connectorId ?? 1)],
                idTag: s.token?.value ?? "",
                meterStart: s.meterStartWh,
                timestamp: iso(s.startedAt),
              },
              ref: { sessionId: s.id },
            },
          ],
        };
      }
      case "SessionEnded": {
        const s = event.session;
        const { [s.id]: transactionId, ...transactionIds } =
          state.transactionIds;
        return {
          state: { ...state, transactionIds },
          calls: [
            {
              action: "StopTransaction",
              payload: {
                // 1.6 errata 3.18: `-1` when no StartTransaction.conf gave an id.
                transactionId: transactionId ?? -1,
                idTag: s.token?.value ?? "",
                meterStop: event.meterStopWh,
                timestamp: iso(event.at),
                ...(event.reason === "Local" ? {} : { reason: event.reason }),
              },
            },
          ],
        };
      }
      case "MeterSampled": {
        const transactionId =
          event.sessionId === null
            ? undefined
            : state.transactionIds[event.sessionId];
        return {
          state,
          calls: [
            {
              action: "MeterValues",
              payload: {
                ...(transactionId === undefined ? {} : { transactionId }),
                connectorId:
                  event.connectorId === null
                    ? 0
                    : state.flat[flatKey(event.evseId, event.connectorId)],
                meterValue: [
                  {
                    timestamp: iso(event.at),
                    sampledValue: [
                      sample16(
                        event.energyWh,
                        "Energy.Active.Import.Register",
                        "Wh",
                      ),
                      sample16(event.powerW, "Power.Active.Import", "W"),
                    ],
                  },
                ],
              },
            },
          ],
        };
      }
      case "HeartbeatDue":
        return { state, calls: [{ action: "Heartbeat", payload: {} }] };
      case "StationAvailabilityChanged": {
        const status = event.available ? "Available" : "Unavailable";
        return {
          state: { ...state, sent: { ...state.sent, 0: status } },
          calls: [statusCall(0, status)],
        };
      }
      case "RequestAnswered":
        return {
          state,
          calls: [],
          answers: [
            { answerTo: event.requestId, payload: { status: event.outcome } },
          ],
        };
      // 1.6 has no message for these: the status change that comes with an
      // energy change is its report.
      case "SessionEnergyChanged":
      case "CommandRejected":
        return { state, calls: [] };
    }
  },

  decodeResult(
    state: State16,
    call: WireCall,
    payload: Json,
    at: number,
  ): Decoded<State16> {
    const commands: Command[] = [];
    switch (call.action) {
      case "BootNotification":
        commands.push({
          type: "RegistrationResult",
          at,
          status:
            (field(payload, "status") as "Accepted" | "Pending" | "Rejected") ??
            "Rejected",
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
          status: tokenStatusOf(payload),
        });
        break;
      case "StartTransaction": {
        const sessionId = String(field(call.ref ?? null, "sessionId"));
        const transactionId = field(payload, "transactionId");
        commands.push({
          type: "SessionConfirmed",
          at,
          sessionId,
          tokenStatus: tokenStatusOf(payload),
        });
        if (typeof transactionId === "number") {
          return {
            state: {
              ...state,
              transactionIds: {
                ...state.transactionIds,
                [sessionId]: transactionId,
              },
            },
            commands,
          };
        }
        break;
      }
    }
    return { state, commands };
  },

  decodeCall(
    state: State16,
    request: WireRequest,
    at: number,
    freshId: string,
  ): Decoded<State16> {
    const { id: requestId, payload } = request;
    // A 1.6 connector id is flat; 0 (or none) is the station.
    const flatId = Number(field(payload, "connectorId") ?? 0);
    const key = Object.keys(state.flat).find((k) => state.flat[k] === flatId);
    const [evseId, connectorId] = (key ?? "0:0").split(":").map(Number);
    switch (request.action) {
      case "RemoteStartTransaction":
        // Without a connector the first EVSE is asked; choosing a free one
        // is the kernel's part and not in the prototype.
        return {
          state,
          commands: [
            {
              type: "RemoteStartRequested",
              at,
              requestId,
              evseId: flatId === 0 ? 1 : evseId,
              connectorId: flatId === 0 ? null : connectorId,
              token: {
                value: String(field(payload, "idTag")),
                kind: "ISO14443",
              },
              remoteStartId: null,
              sessionId: freshId,
            },
          ],
        };
      case "RemoteStopTransaction": {
        const transactionId = field(payload, "transactionId");
        const sessionId = Object.keys(state.transactionIds).find(
          (s) => state.transactionIds[s] === transactionId,
        );
        return {
          state,
          commands: [
            {
              type: "RemoteStopRequested",
              at,
              requestId,
              sessionId: sessionId ?? null,
            },
          ],
        };
      }
      case "ChangeAvailability":
        return {
          state,
          commands: [
            {
              type: "SetAvailability",
              at,
              requestId,
              // An id the station does not have reaches the kernel as an
              // EVSE that does not exist, and is rejected there.
              scope:
                flatId === 0
                  ? { evseId: null, connectorId: null }
                  : key === undefined
                    ? { evseId: -1, connectorId: null }
                    : { evseId, connectorId },
              availability:
                field(payload, "type") === "Operative"
                  ? "operative"
                  : "inoperative",
            },
          ],
        };
      default:
        return { state, commands: [] };
    }
  },
};

const sample16 = (value: number, measurand: string, unit: string): Json => ({
  value: String(value),
  context: "Sample.Periodic",
  measurand,
  unit,
});
