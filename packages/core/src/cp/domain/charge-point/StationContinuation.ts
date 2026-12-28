import type { SnapshotPart } from "../../../station-kernel/snapshot";
import {
  registrationFacts,
  type RegistrationState,
} from "../../../station-kernel/registration";
import type { TariffCostState } from "../../../station-kernel/tariffCost";
import type { TimersState } from "../../../station-kernel/timers";
import type { ActiveChargingProfile } from "../connector/Connector";
import type { StoredPendingMessage } from "../persistence/PendingMessageRepository";
import type { Reservation } from "../reservation/Reservation";
import type { ChargePointHeartbeat } from "../services/ChargePointHeartbeat";
import type { SimClock } from "../../shared/clock";
import type { ChargePointSocket } from "../transport/ChargePointSocket";
import type { Outbox } from "../transport/Outbox";
import {
  isChargePointStatus,
  OCPPStatus,
  type ChargePointStatus,
} from "../types/OcppTypes";
import type { BootLifecycle, BootState } from "./BootLifecycle";
import type { ConfigurationStore } from "./ConfigurationStore";
import type { ConnectorStatusControl } from "./ConnectorStatusControl";
import type { OutageLifecycle } from "./OutageLifecycle";
import type { PowerLossController } from "./PowerLossController";
import type { TariffCostDisplay } from "./TariffCostDisplay";

/** Version of the `connection` part of a station snapshot. */
export const CONNECTION_PART_VERSION = 1;

/** A reservation as the connection part carries it. */
export type SavedReservation = Omit<Reservation, "expiryDate" | "createdAt"> & {
  readonly expiresAt: number;
  readonly createdAt: number;
};

export const savedReservation = ({
  expiryDate,
  createdAt,
  ...rest
}: Reservation): SavedReservation => ({
  ...rest,
  expiresAt: expiryDate.getTime(),
  createdAt: createdAt.getTime(),
});

export const reservationOf = ({
  expiresAt,
  createdAt,
  ...rest
}: SavedReservation): Reservation => ({
  ...rest,
  expiryDate: new Date(expiresAt),
  createdAt: new Date(createdAt),
});

/** What the station recorded when the current outage began. Dates are epoch
 *  milliseconds. */
export interface SavedOutage {
  readonly since: number;
  readonly status: ChargePointStatus;
  /** The connectors the outage made Unavailable, with the status they had. */
  readonly withdrawn: readonly (readonly [number, OCPPStatus])[];
  readonly reservations: readonly SavedReservation[];
  readonly profiles: readonly ActiveChargingProfile[];
}

/**
 * The connection of a station as a snapshot carries it: not the socket, but
 * what the station knows about it and what it will do next.
 */
export interface SavedConnection {
  /** `open`; `waiting`: between two attempts, or in one; `off`: nobody wants
   *  one (never connected, disconnected by the operator, gave up). */
  readonly link: "open" | "waiting" | "off";
  /** With `waiting`: the attempt that comes next, and when. */
  readonly reconnect?: { readonly attempts: number; readonly dueAt: number };
  readonly bootOnNextOpen: boolean;
  readonly bootRetries: number;
  readonly startupEventPending: boolean;
  readonly heartbeatSeconds: number;
  readonly status: ChargePointStatus;
  /** The statuses the CSMS has confirmed. */
  readonly acknowledged: readonly (readonly [number, OCPPStatus])[];
  readonly outage?: SavedOutage;
  /** OCPP 2.x: the reservations a restart holds back until its boot is
   *  Accepted (B01.FR.13). Absent when there are none. */
  readonly reservationsForBoot?: readonly SavedReservation[];
}

const STATUSES: readonly unknown[] = Object.values(OCPPStatus);

const isStatusList = (value: unknown): boolean =>
  Array.isArray(value) &&
  value.every(
    (e) =>
      Array.isArray(e) && Number.isInteger(e[0]) && STATUSES.includes(e[1]),
  );

const isStationStatus = (value: unknown): boolean =>
  typeof value === "string" && isChargePointStatus(value as OCPPStatus);

/** Whether `value` is a {@link SavedConnection} this build can go on from. What
 *  the lists of its outage hold is checked by the restore, as in the slices. */
export function isSavedConnection(value: unknown): value is SavedConnection {
  if (typeof value !== "object" || value === null) return false;
  const c = value as Partial<SavedConnection>;
  const { reconnect, outage, reservationsForBoot } = c;
  return (
    (c.link === "open" || c.link === "waiting" || c.link === "off") &&
    typeof c.bootOnNextOpen === "boolean" &&
    typeof c.startupEventPending === "boolean" &&
    Number.isInteger(c.bootRetries) &&
    Number.isFinite(c.heartbeatSeconds) &&
    isStationStatus(c.status) &&
    isStatusList(c.acknowledged) &&
    (c.link !== "waiting" ||
      (Number.isInteger(reconnect?.attempts) &&
        Number.isFinite(reconnect?.dueAt))) &&
    (reservationsForBoot === undefined || Array.isArray(reservationsForBoot)) &&
    (outage === undefined ||
      (Number.isFinite(outage?.since) &&
        isStationStatus(outage.status) &&
        isStatusList(outage.withdrawn) &&
        Array.isArray(outage.profiles) &&
        Array.isArray(outage.reservations)))
  );
}

export interface StationContinuationHost {
  readonly acceptsHeartbeat: (seconds: number) => void;
  readonly boot: () => BootLifecycle;
  readonly clock: () => SimClock;
  readonly configuration: () => ConfigurationStore;
  readonly heartbeat: () => ChargePointHeartbeat;
  readonly ocppVersion: () => string;
  readonly outage: () => OutageLifecycle;
  readonly outbox: () => Outbox;
  readonly power: () => PowerLossController;
  readonly state: BootState;
  readonly statusControl: () => ConnectorStatusControl;
  readonly tariffCost: () => TariffCostDisplay;
  readonly webSocket: () => ChargePointSocket | null;
}

/**
 * What a snapshot takes of the running station beside its document and its
 * rows, and puts back into the station built over them.
 */
export class StationContinuation {
  constructor(private readonly host: StationContinuationHost) {}

  /** The messages waiting for delivery, by ascending `seq`. */
  outboxRows(): StoredPendingMessage[] {
    return this.host.outbox().pendingRows();
  }

  restoreTariffCost(state: TariffCostState): void {
    this.host.tariffCost().restore(state);
  }

  /** The `connection` part; none for a SOAP station, which has no connection. */
  connectionPart(): SnapshotPart | undefined {
    const { host } = this;
    const socket = host.webSocket();
    if (!socket) return undefined;
    const { attempts, dueAt, link } = socket.reconnects.linkState();
    const outage = host.outage().recorded();
    const reservationsForBoot = host.outage().reservationsForBoot();
    const data: SavedConnection = {
      link,
      ...(link === "waiting" && { reconnect: { attempts, dueAt } }),
      bootOnNextOpen: host.outage().bootOnNextOpen,
      bootRetries: host.boot().bootRetries,
      startupEventPending: host.boot().startupEventPending,
      heartbeatSeconds: host.heartbeat().intervalSeconds,
      status: host.statusControl().stationStatus,
      acknowledged: host.statusControl().acknowledged.all(),
      ...(outage && { outage }),
      ...(reservationsForBoot.length > 0 && { reservationsForBoot }),
    };
    return {
      v: CONNECTION_PART_VERSION,
      data: JSON.parse(JSON.stringify(data)) as SavedConnection,
    };
  }

  /**
   * Go on with the connection of the snapshot. One that was open is lost at
   * this instant, as after a loss of the network, and the station connects
   * again at once; one that waited is tried again when the next attempt was
   * due, with the count it had; without one the station stays disconnected.
   * Whether a BootNotification follows is the rule for every reconnect
   * (`bootOnReconnect`). A BootNotification that was to be sent again
   * (Rejected, or Pending on 2.x) goes out when it was due, not before.
   *
   * The reservations and the profiles an outage took off the station come back
   * with the connection only if asked for, and so do the reservations a restart
   * holds back until its boot is Accepted.
   */
  resumeConnection(
    saved: SavedConnection,
    document: {
      readonly registration?: RegistrationState;
      readonly timers?: TimersState;
    },
    keep: { readonly reservations: boolean; readonly profiles: boolean },
  ): void {
    const { host } = this;
    const outage = host.outage();
    const boot = host.boot();
    const facts = registrationFacts(document.registration);
    host.state.bootReason = facts.reason;
    host.state.bootPending = facts.pending;
    host.state.bootUnanswered = facts.unanswered;
    host.state.bootedWith = boot.atThisCsms(facts.bootedWith);
    host.state.bootSentFingerprint = boot.atThisCsms(facts.sentFingerprint);
    boot.bootRetries = saved.bootRetries;
    boot.startupEventPending = saved.startupEventPending;
    outage.bootOnNextOpen = saved.bootOnNextOpen;
    if (keep.reservations && saved.reservationsForBoot) {
      outage.restoreForBoot(saved.reservationsForBoot);
    }
    if (saved.link === "off") return;

    if (saved.heartbeatSeconds > 0) {
      if (
        host.ocppVersion().startsWith("OCPP-1.6") &&
        host.configuration().getInteger("HeartbeatInterval") !==
          saved.heartbeatSeconds
      ) {
        host
          .configuration()
          .setRuntimeValue("HeartbeatInterval", saved.heartbeatSeconds);
      }
      // Only the interval: the timer starts with the connection.
      host.acceptsHeartbeat(saved.heartbeatSeconds);
      host.heartbeat().cleanup();
    }
    for (const [id, status] of saved.acknowledged) {
      host.statusControl().acknowledged.note(id, status);
    }
    const now = host.clock().now();
    const retry = document.timers?.deadlines.bootRetry;
    if (retry) boot.resumeRetry(retry.dueAt);

    if (saved.link === "open") {
      host.statusControl().stationStatus = saved.status;
      outage.holdBoot = retry !== undefined;
      outage.lose();
      outage.reconnect(0, 0);
      return;
    }
    if (saved.outage) {
      outage.restoreRecord({
        ...saved.outage,
        reservations: keep.reservations ? saved.outage.reservations : [],
        profiles: keep.profiles ? saved.outage.profiles : [],
      });
    }
    const { attempts, dueAt } = saved.reconnect!;
    outage.reconnect(attempts, Math.max(0, dueAt - now));
  }

  /** A station without power has no connection to go on with. */
  get powered(): boolean {
    return !this.host.power().poweredOff;
  }
}
