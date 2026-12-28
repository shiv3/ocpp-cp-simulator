import { ReservationStatus } from "../types/OcppTypes";
import type { Logger } from "../../shared/Logger";
import { LogType } from "../../shared/Logger";
import { realClock } from "../../shared/clock";
import type { SimClock } from "../../shared/clock";
import { StationState } from "../services/StationState";
import { StationTimers } from "../services/StationTimers";
import {
  dropReservation,
  lapsedReservations,
  normalizeReservations,
  refuseReservation,
  reservationAdmits,
  reservationById,
  reservationList,
  reservationOnConnector,
  storeReservation,
  type ReservationValue,
} from "../../../station-kernel/reservations";

export { reservationAdmits };

/**
 * Reservation data structure
 * Represents an active reservation on a connector
 */
export interface Reservation {
  reservationId: number;
  connectorId: number;
  /** With connector 0: the connector type the EVSE must have (2.x). */
  connectorType?: string;
  expiryDate: Date;
  idTag: string;
  parentIdTag?: string;
  createdAt: Date;
}

/** What the manager asks the station's topology (#628). */
export interface ReservationPlaces {
  /** The connector a reservation of `connectorId` is kept under: a 2.x
   *  reservation is for the whole EVSE (H01.FR.23). */
  holderOf(connectorId: number): number;
  /** Whether the EVSE of `connectorId` has a connector of the type. */
  offersType(connectorId: number, connectorType: string): boolean;
}

const EACH_ITS_OWN: ReservationPlaces = {
  holderOf: (connectorId) => connectorId,
  offersType: () => false,
};

/** The kinds of this manager's deadlines in the station's timers. */
const RESERVATION_EXPIRY = "reservationExpiry";
const RESERVATION_SWEEP = "reservationSweep";

function toReservation(value: ReservationValue): Reservation {
  return {
    reservationId: value.reservationId,
    connectorId: value.connectorId,
    ...(value.connectorType !== undefined
      ? { connectorType: value.connectorType }
      : {}),
    expiryDate: new Date(value.expiresAt),
    idTag: value.idTag,
    parentIdTag: value.parentIdTag,
    createdAt: new Date(value.createdAt),
  };
}

function toValue(reservation: Reservation): ReservationValue {
  return {
    reservationId: reservation.reservationId,
    connectorId: reservation.connectorId,
    ...(reservation.connectorType !== undefined
      ? { connectorType: reservation.connectorType }
      : {}),
    expiresAt: reservation.expiryDate.getTime(),
    idTag: reservation.idTag,
    ...(reservation.parentIdTag !== undefined
      ? { parentIdTag: reservation.parentIdTag }
      : {}),
    createdAt: reservation.createdAt.getTime(),
  };
}

/**
 * ReservationManager
 * The window onto the reservations of a charge point: the list is the
 * `reservations` slice of the station's state document
 * (`station-kernel/reservations.ts`), which this class does not copy. It reads
 * the slice, changes it through {@link StationState.apply} with the kernel's
 * pure functions, and arms the expiry deadlines in the station's timers.
 */
export class ReservationManager {
  private logger: Logger;
  /** Invoked with the connector id each time a reservation is dropped by
   *  cleanupExpiredReservations() because its expiry passed — from the periodic
   *  timer, or lazily via getReservationForConnector()/getAllReservations() —
   *  and by expireLapsed() for one that expired while the link was down. Lets
   *  the owner (ChargePoint) return the connector Reserved → Available and emit
   *  the StatusNotification; without it a lapsed reservation left the connector
   *  stuck Reserved on the wire. Explicit cancel/use paths delete directly and
   *  do NOT fire this — their status transition is handled by the caller. */
  private readonly onExpire?: (
    connectorId: number,
    reservation: Reservation,
  ) => void;

  private readonly clock: SimClock;
  /** The station's timers: one deadline `reservationExpiry:<id>` per
   *  reservation, armed at its `expiryDate` (#739), and the periodic
   *  `reservationSweep`. */
  private readonly timers: StationTimers;

  constructor(
    logger: Logger,
    onExpire?: (connectorId: number, reservation: Reservation) => void,
    clock: SimClock = realClock,
    timers: StationTimers = new StationTimers(clock),
    private readonly state: StationState = new StationState(),
    private readonly places: ReservationPlaces = EACH_ITS_OWN,
  ) {
    this.clock = clock;
    this.timers = timers;
    timers.register(RESERVATION_EXPIRY, (key) => this.onExpiryDue(Number(key)));
    timers.register(RESERVATION_SWEEP, () => this.cleanupExpiredReservations());
    this.logger = logger;
    this.onExpire = onExpire;
    this.startCleanupTimer();
  }

  /**
   * Create a new reservation
   * @param connectorId Connector ID (0 = any connector)
   * @param expiryDate Expiry date/time
   * @param idTag ID tag for which the reservation is made
   * @param parentIdTag Optional parent ID tag
   * @param reservationId Reservation ID from central system
   * @param options `replaceExisting`: OCPP 1.6 ReserveNow replaces the
   *   reservation that has the same `reservationId` (#595); the other checks
   *   run as if it were already gone, and it is only dropped when the new one
   *   is accepted (2.x passes it too, OCPP 2.0.1 H01.FR.02). Without it a
   *   repeated id is `Rejected`.
   *   `shareAnyConnector`: connector-0 reservations do not exclude each other
   *   (1.6 only needs one connector kept free per reservation); the caller
   *   checks that enough connectors remain.
   * @returns ReservationStatus
   */
  createReservation(
    connectorId: number,
    expiryDate: Date,
    idTag: string,
    parentIdTag: string | undefined,
    reservationId: number,
    options: {
      replaceExisting?: boolean;
      shareAnyConnector?: boolean;
      /** With connector 0: the connector type it asks for. */
      connectorType?: string;
    } = {},
  ): ReservationStatus {
    const holder = this.holderOf(connectorId);
    const replaced = options.replaceExisting
      ? this.getReservation(reservationId)
      : undefined;
    if (replaced) this.drop(reservationId);
    const status = this.tryCreate(
      holder,
      expiryDate,
      idTag,
      parentIdTag,
      reservationId,
      options.shareAnyConnector === true,
      options.connectorType,
    );
    if (replaced && status !== ReservationStatus.Accepted) {
      this.store(replaced);
    }
    return status;
  }

  private tryCreate(
    connectorId: number,
    expiryDate: Date,
    idTag: string,
    parentIdTag: string | undefined,
    reservationId: number,
    shareAnyConnector: boolean,
    connectorType: string | undefined,
  ): ReservationStatus {
    // The id is looked at before expired reservations are cleaned up, as
    // before; the connector after (`reservationOn` cleans up first).
    if (this.getReservation(reservationId)) {
      return this.refuse(
        { status: "Rejected", reason: "duplicate-id" },
        connectorId,
        reservationId,
        expiryDate,
      );
    }
    if (!(shareAnyConnector && connectorId === 0)) {
      this.cleanupExpiredReservations();
    }
    const refusal = refuseReservation(
      this.state.get("reservations"),
      {
        reservationId,
        connectorId,
        expiresAt: expiryDate.getTime(),
        shareAnyConnector,
      },
      this.clock.now(),
    );
    if (refusal) {
      return this.refuse(refusal, connectorId, reservationId, expiryDate);
    }

    const reservation: Reservation = {
      reservationId,
      connectorId,
      connectorType,
      expiryDate,
      idTag,
      parentIdTag,
      createdAt: new Date(this.clock.now()),
    };

    this.store(reservation);

    this.logger.info(
      `Created reservation ${reservationId} for connector ${connectorId} (idTag: ${idTag}, expiry: ${expiryDate})`,
      LogType.GENERAL,
    );

    return ReservationStatus.Accepted;
  }

  /** Log why a reservation was not made and give the status for it. */
  private refuse(
    refusal: { status: "Rejected" | "Occupied"; reason: string },
    connectorId: number,
    reservationId: number,
    expiryDate: Date,
  ): ReservationStatus {
    const message =
      refusal.reason === "duplicate-id"
        ? `Reservation ID ${reservationId} already exists`
        : refusal.reason === "connector-reserved"
          ? `Connector ${connectorId} already has an active reservation`
          : `Reservation expiry date is in the past: ${expiryDate}`;
    this.logger.warn(message, LogType.GENERAL);
    return refusal.status === "Occupied"
      ? ReservationStatus.Occupied
      : ReservationStatus.Rejected;
  }

  /**
   * Cancel an existing reservation
   * @param reservationId Reservation ID to cancel
   * @returns true if cancelled successfully, false if not found
   */
  cancelReservation(reservationId: number): boolean {
    const reservation = this.getReservation(reservationId);
    if (!reservation) {
      this.logger.warn(
        `Reservation ${reservationId} not found`,
        LogType.GENERAL,
      );
      return false;
    }

    this.drop(reservationId);

    this.logger.info(
      `Cancelled reservation ${reservationId} (connector: ${reservation.connectorId})`,
      LogType.GENERAL,
    );

    return true;
  }

  /**
   * Use a reservation (mark as used and remove it)
   * Called when a transaction starts
   * @param reservationId Reservation ID to use
   * @returns true if used successfully, false if not found
   */
  useReservation(reservationId: number): boolean {
    const reservation = this.getReservation(reservationId);
    if (!reservation) {
      return false;
    }

    this.drop(reservationId);

    this.logger.info(
      `Used reservation ${reservationId} (connector: ${reservation.connectorId})`,
      LogType.GENERAL,
    );

    return true;
  }

  /**
   * The reservation made for exactly `connectorId` (connector 0 included; on
   * 2.x its EVSE), if any. A connector-0 reservation is never returned for another connector.
   */
  reservationOn(connectorId: number): Reservation | undefined {
    this.cleanupExpiredReservations();
    const value = reservationOnConnector(
      this.state.get("reservations"),
      this.holderOf(connectorId),
    );
    return value ? toReservation(value) : undefined;
  }

  /** Whether {@link reservationOn} finds a reservation for `connectorId`. */
  hasReservationOn(connectorId: number): boolean {
    return this.reservationOn(connectorId) !== undefined;
  }

  /**
   * The reservation that applies to a session of `idTag` on `connectorId`
   * (OCPP 1.6 §5.13, §3.11; 2.0.1 H03.FR.01-06): the one made for exactly that
   * connector, else a connector-0 reservation (of a connector type the EVSE
   * has, if it names one), provided it admits the tag
   * ({@link reservationAdmits}; `parentOfTag` is the tag's parent id or
   * groupIdToken when the station knows it). A reservation held by someone
   * else is never returned, so another tag's session neither consumes nor
   * cancels it; whether such a session is *refused* is the caller's decision
   * ({@link reservationOn}).
   */
  reservationFor(
    connectorId: number,
    idTag: string,
    parentOfTag?: string,
  ): Reservation | undefined {
    const exact = this.reservationOn(connectorId);
    if (exact) {
      return reservationAdmits(exact, idTag, parentOfTag) ? exact : undefined;
    }
    if (connectorId === 0) return undefined;
    const mine = this.list().filter(
      (r) =>
        this.isForAnyLike(r, connectorId) &&
        reservationAdmits(r, idTag, parentOfTag),
    );
    // The one for its type first: the other can still be used elsewhere.
    return mine.find((r) => r.connectorType !== undefined) ?? mine[0];
  }

  /** The connector a reservation of `connectorId` is kept under. */
  holderOf(connectorId: number): number {
    return this.places.holderOf(connectorId);
  }

  /** Whether a session on `connectorId` could use `reservation`: it is for its
   *  connector or EVSE, or for any (of its connector type, H03.FR.02). */
  concerns(reservation: Reservation, connectorId: number): boolean {
    return (
      reservation.connectorId === this.holderOf(connectorId) ||
      this.isForAnyLike(reservation, connectorId)
    );
  }

  private isForAnyLike(
    { connectorId: reserved, connectorType }: Reservation,
    connectorId: number,
  ): boolean {
    return (
      reserved === 0 &&
      (connectorType === undefined ||
        this.places.offersType(connectorId, connectorType))
    );
  }

  /**
   * Terminate every reservation `selector` names, without the expiry callback
   * (the caller reports the termination): the reservations on one connector,
   * or all of them. OCPP 1.6 §5.13 (a connector or the station becoming
   * Faulted or Unavailable ends the reservation), 2.0.1 H01.FR.16/17.
   * @returns the terminated reservations
   */
  terminateReservations(
    selector: { connectorId: number } | "all",
  ): Reservation[] {
    const terminated = this.list().filter(
      (r) =>
        selector === "all" ||
        r.connectorId === this.holderOf(selector.connectorId),
    );
    for (const reservation of terminated) {
      this.drop(reservation.reservationId);
      this.logger.info(
        `Terminated reservation ${reservation.reservationId} (connector: ${reservation.connectorId})`,
        LogType.GENERAL,
      );
    }
    return terminated;
  }

  /**
   * Get reservation for a specific connector, falling back to any connector-0
   * reservation whatever its tag. Only for observing ("is there a reservation
   * that could concern this connector?"); consuming or cancelling goes through
   * {@link reservationFor} / {@link reservationOn}.
   * @param connectorId Connector ID
   * @returns Reservation if found, undefined otherwise
   */
  getReservationForConnector(connectorId: number): Reservation | undefined {
    // First, clean up expired reservations
    this.cleanupExpiredReservations();

    // Check for exact connector match
    for (const reservation of this.list()) {
      if (reservation.connectorId === this.holderOf(connectorId)) {
        return reservation;
      }
    }

    // If connectorId is not 0, also check for reservations on connector 0 (any connector)
    if (connectorId !== 0) {
      for (const reservation of this.list()) {
        if (this.isForAnyLike(reservation, connectorId)) {
          return reservation;
        }
      }
    }

    return undefined;
  }

  /**
   * Get reservation by ID
   * @param reservationId Reservation ID
   * @returns Reservation if found, undefined otherwise
   */
  getReservation(reservationId: number): Reservation | undefined {
    const value = reservationById(
      this.state.get("reservations"),
      reservationId,
    );
    return value ? toReservation(value) : undefined;
  }

  /**
   * Get all active reservations
   * @returns Array of all reservations
   */
  getAllReservations(): Reservation[] {
    this.cleanupExpiredReservations();
    return this.list();
  }

  /**
   * Check if a connector is reserved
   * @param connectorId Connector ID
   * @returns true if reserved, false otherwise
   */
  isConnectorReserved(connectorId: number): boolean {
    return this.getReservationForConnector(connectorId) !== undefined;
  }

  /**
   * Clean up expired reservations
   */
  cleanupExpiredReservations(): void {
    const expiredReservationIds = lapsedReservations(
      this.state.get("reservations"),
      this.clock.now(),
    ).map((r) => r.reservationId);

    for (const id of expiredReservationIds) {
      const reservation = this.getReservation(id);
      this.drop(id);
      this.logger.info(
        `Cleaned up expired reservation ${id} (connector: ${reservation?.connectorId})`,
        LogType.GENERAL,
      );
      // Return the connector to Available on the wire — the reservation
      // lapsed without an explicit CancelReservation, so nothing else would.
      if (reservation) this.notifyExpired(reservation);
    }
  }

  /**
   * Hand a lapsed reservation to the owner. Guarded: this runs from the
   * timers, so an uncaught throw would escape them and could stop future
   * cleanups. Isolate it and keep cleaning up.
   */
  private notifyExpired(reservation: Reservation): void {
    try {
      this.onExpire?.(reservation.connectorId, reservation);
    } catch (err) {
      this.logger.error(
        `onExpire callback threw for connector ${reservation.connectorId}: ${String(err)}`,
        LogType.GENERAL,
      );
    }
  }

  /** The reservations in the order they were made. */
  private list(): Reservation[] {
    return reservationList(this.state.get("reservations")).map(toReservation);
  }

  private change(
    step: (list: readonly ReservationValue[]) => readonly ReservationValue[],
  ): void {
    this.state.apply("reservations", (current) => ({
      next: normalizeReservations(step(reservationList(current))),
      result: undefined,
    }));
  }

  private store(reservation: Reservation): void {
    this.change((list) => storeReservation(list, toValue(reservation)));
    this.armExpiry(reservation);
  }

  private drop(reservationId: number): void {
    this.change((list) => dropReservation(list, reservationId));
    this.timers.cancel(`${RESERVATION_EXPIRY}:${reservationId}`);
  }

  /**
   * #739, OCPP 1.6 §5.13 / 2.0.1 H04.FR.01: the reservation is ended at its
   * `expiryDate`, not at the next 60 s sweep. A timer that fires a tick early
   * re-arms for what is left.
   */
  private armExpiry(reservation: Reservation): void {
    const delay = Math.max(
      1,
      reservation.expiryDate.getTime() - this.clock.now(),
    );
    this.timers.arm(
      `${RESERVATION_EXPIRY}:${reservation.reservationId}`,
      delay,
    );
  }

  /** The expiry deadline of one reservation fell due. A timer that fires a
   *  tick early re-arms for what is left. */
  private onExpiryDue(reservationId: number): void {
    this.cleanupExpiredReservations();
    const reservation = this.getReservation(reservationId);
    if (reservation) this.armExpiry(reservation);
  }

  /**
   * Start the periodic sweep (every minute): only a fallback now that each
   * reservation has its own expiry timer.
   */
  private startCleanupTimer(): void {
    this.timers.armEvery(RESERVATION_SWEEP, 60000); // Run every minute
  }

  /**
   * Stop automatic cleanup timer
   */
  stopCleanupTimer(): void {
    this.timers.cancel(RESERVATION_SWEEP);
  }

  /**
   * Put reservations back after a connection loss that was not a reboot
   * (#702): those whose expiry has not passed, with the cleanup timer
   * running again. Returns the ones restored and the ones that expired
   * while the link was down; the caller ends the latter with
   * {@link expireLapsed} once the connectors have their status back.
   */
  restore(reservations: readonly Reservation[]): {
    restored: Reservation[];
    lapsed: Reservation[];
  } {
    const now = this.clock.now();
    const restored: Reservation[] = [];
    const lapsed: Reservation[] = [];
    for (const reservation of reservations) {
      (reservation.expiryDate.getTime() > now ? restored : lapsed).push(
        reservation,
      );
    }
    // `store` arms each one's expiry timer: `dispose()` cleared them when
    // the link was lost, and without it the 60 s sweep would end a
    // reservation up to a minute late (#839, H04.FR.01).
    for (const reservation of restored) {
      this.store({ ...reservation });
    }
    if (!this.timers.isArmed(RESERVATION_SWEEP)) this.startCleanupTimer();
    return { restored, lapsed };
  }

  /**
   * End reservations that expired while the link was down (the `lapsed` of
   * {@link restore}) through the expiry path, so the owner reports them as
   * for an expiry timer (#839, 2.0.1 H04.FR.01).
   */
  expireLapsed(lapsed: readonly Reservation[]): void {
    for (const reservation of lapsed) {
      this.logger.info(
        `Reservation ${reservation.reservationId} expired while offline (connector: ${reservation.connectorId})`,
        LogType.GENERAL,
      );
      this.notifyExpired(reservation);
    }
  }

  /**
   * Cleanup all resources
   */
  dispose(): void {
    this.stopCleanupTimer();
    this.clearAll();
  }

  /** Forget every reservation, without a status report (a reboot of a
   *  station that does not keep them). The sweep goes on. */
  clearAll(): void {
    this.timers.cancelKind(RESERVATION_EXPIRY);
    this.state.put("reservations", undefined);
  }
}
