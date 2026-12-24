/**
 * The reservations of a station as state (docs/analyses/station-core.md, slice
 * `reservations`): the list of active reservations in the order they were
 * made, each with its connector (0: any), the identifier it is for, an optional
 * parent identifier or group, and the instants it was made and expires at, as
 * epoch milliseconds. Plain JSON, absent from the document while there is no
 * reservation. Every change is a pure function from the slice to the next one;
 * the time is an argument.
 *
 * The expiry deadlines are the `timers` slice's, armed by `ReservationManager`,
 * the window onto this slice.
 *
 * Nothing in this directory may import anything outside it.
 */

export interface ReservationValue {
  readonly reservationId: number;
  /** 0: any connector. */
  readonly connectorId: number;
  /** With connector 0 on 2.x: an EVSE with a connector of this type (H01.FR.06). */
  readonly connectorType?: string;
  /** Epoch ms after which the reservation is over. */
  readonly expiresAt: number;
  readonly idTag: string;
  readonly parentIdTag?: string;
  /** Epoch ms. */
  readonly createdAt: number;
}

export type ReservationsState = readonly ReservationValue[];

const NONE: ReservationsState = [];

/** The slice for a list that holds nothing: absent. */
export function normalizeReservations(
  list: ReservationsState,
): ReservationsState | undefined {
  return list.length === 0 ? undefined : list;
}

export function reservationList(
  state: ReservationsState | undefined,
): ReservationsState {
  return state ?? NONE;
}

export function reservationById(
  state: ReservationsState | undefined,
  reservationId: number,
): ReservationValue | undefined {
  return reservationList(state).find((r) => r.reservationId === reservationId);
}

/** The reservation made for exactly `connectorId` (0 included), if any. */
export function reservationOnConnector(
  state: ReservationsState | undefined,
  connectorId: number,
): ReservationValue | undefined {
  return reservationList(state).find((r) => r.connectorId === connectorId);
}

/** `reservation` in the list: in place of one with the same id, else at the end. */
export function storeReservation(
  state: ReservationsState | undefined,
  reservation: ReservationValue,
): ReservationsState {
  const list = reservationList(state);
  return list.some((r) => r.reservationId === reservation.reservationId)
    ? list.map((r) =>
        r.reservationId === reservation.reservationId ? reservation : r,
      )
    : [...list, reservation];
}

export function dropReservation(
  state: ReservationsState | undefined,
  reservationId: number,
): ReservationsState {
  return reservationList(state).filter(
    (r) => r.reservationId !== reservationId,
  );
}

/** Reservations whose expiry is at or before `now`, in list order. */
export function lapsedReservations(
  state: ReservationsState | undefined,
  now: number,
): ReservationValue[] {
  return reservationList(state).filter((r) => r.expiresAt <= now);
}

/**
 * How many of the reservations that name no EVSE can have one each at the same
 * time (H01.FR.07, H01.FR.09): `wanted` is the connector type each asks for, if
 * any, and `evses` the types each EVSE has on offer.
 */
export function reservationsServed(
  wanted: readonly (string | undefined)[],
  evses: readonly ReadonlySet<string>[],
): number {
  /** EVSE index -> the reservation that has it. */
  const holder = new Map<number, number>();
  const place = (reservation: number, tried: Set<number>): boolean => {
    const type = wanted[reservation];
    return evses.some((types, evse) => {
      if (tried.has(evse) || (type !== undefined && !types.has(type))) {
        return false;
      }
      tried.add(evse);
      const other = holder.get(evse);
      if (other !== undefined && !place(other, tried)) return false;
      holder.set(evse, reservation);
      return true;
    });
  };
  return wanted.filter((_, reservation) => place(reservation, new Set()))
    .length;
}

export interface ReservationRequest {
  readonly reservationId: number;
  readonly connectorId: number;
  readonly expiresAt: number;
  /**
   * Connector-0 reservations do not exclude each other (1.6 only needs one
   * connector kept free per reservation); the caller checks that enough
   * connectors remain.
   */
  readonly shareAnyConnector: boolean;
}

/** Why a reservation is not made; the status the CSMS gets follows from it. */
export type ReservationRefusal =
  | { readonly status: "Rejected"; readonly reason: "duplicate-id" }
  | { readonly status: "Occupied"; readonly reason: "connector-reserved" }
  | { readonly status: "Rejected"; readonly reason: "expiry-in-the-past" };

/**
 * Whether a reservation can be made now, or why not: the id is not in use, the
 * connector has none of its own (a connector-0 reservation is not "on" any
 * connector, so it neither blocks a specific reservation nor, with
 * `shareAnyConnector`, another connector-0 one), and the expiry is ahead.
 */
export function refuseReservation(
  state: ReservationsState | undefined,
  request: ReservationRequest,
  now: number,
): ReservationRefusal | undefined {
  if (reservationById(state, request.reservationId)) {
    return { status: "Rejected", reason: "duplicate-id" };
  }
  const existing =
    request.shareAnyConnector && request.connectorId === 0
      ? undefined
      : reservationOnConnector(state, request.connectorId);
  if (existing) return { status: "Occupied", reason: "connector-reserved" };
  if (request.expiresAt <= now) {
    return { status: "Rejected", reason: "expiry-in-the-past" };
  }
  return undefined;
}

/**
 * Whether a session of `idTag` may use `reservation` (OCPP 1.6 §5.13: the
 * `idTag`, or a parent idTag equal to the reservation's `parentIdTag`; 2.0.1
 * H03.FR.01/04: the idToken, or the groupIdToken). `parentOfTag` is the
 * presented tag's parent id / groupIdToken as the station knows it, if it
 * does. The presented tag being the reservation's parent tag itself counts too
 * (#595).
 */
export function reservationAdmits(
  reservation: { readonly idTag: string; readonly parentIdTag?: string },
  idTag: string,
  parentOfTag?: string,
): boolean {
  if (reservation.idTag === idTag) return true;
  const { parentIdTag } = reservation;
  return (
    parentIdTag !== undefined &&
    (parentIdTag === idTag ||
      (parentOfTag !== undefined && parentOfTag === parentIdTag))
  );
}
