import type { ChargePoint } from "../charge-point/ChargePoint";
import { OCPPStatus, ReservationStatus } from "../types/OcppTypes";
import type { StartRefusal } from "../../../station-kernel/session";
import type { Connector } from "../connector/Connector";
import { reservationsServed } from "../../../station-kernel/reservations";
import { takesEvse } from "../../../station-kernel/evse";
import { connectorsHeldWith } from "../topology/evseConnectors";
import { evseTakenBy } from "../topology/evseExclusion";
import { isOcpp2Version } from "../types/OcppVersion";

/**
 * The reservation model both OCPP versions share (#595, #709-#712, #721,
 * #731): which connectors can still take a reservation or a session, the
 * capacity rule that keeps one connector for each reservation that names none,
 * and the status the connectors show for them. The spec clauses agree where
 * this module is shared: 1.6 §5.13 and 2.0.1 H01.FR.04/07/18/19/20.
 */

/**
 * Whether the station takes a reservation that names no connector: 1.6
 * `ReserveConnectorZeroSupported`, 2.x `ReservationCtrlr.NonEvseSpecific`
 * (one value, two names; H01.FR.18/19). Unset means false.
 */
export function unspecifiedReservationsSupported(cp: ChargePoint): boolean {
  return cp.configuration.getBoolean("ReserveConnectorZeroSupported") === true;
}

/** The EVSE a connector counts as: a station has room for one session per EVSE. */
const evseOf = (cp: ChargePoint, connectorId: number): number =>
  cp.topology.evseOf(connectorId) ?? connectorId;

/** The EVSEs with a reservation of their own (1.6: of one of their
 *  connectors). */
const reservedEvses = (
  cp: ChargePoint,
  held: readonly { readonly connectorId: number }[],
): Set<number> =>
  new Set(
    held
      .filter((r) => r.connectorId !== 0)
      .map((r) => evseOf(cp, r.connectorId)),
  );

/** Connectors that can still take a reservation or a session right now. */
function freeConnectors(cp: ChargePoint) {
  const two = isOcpp2Version(cp.ocppVersion);
  return [...cp.connectors.values()].filter(
    (c) =>
      c.id !== 0 &&
      c.status !== OCPPStatus.Faulted &&
      c.availability === "Operative" &&
      !c.transaction &&
      evseTakenBy(cp, c.id) === undefined &&
      // 2.x counts EVSEs that are Available (H01.FR.04); a Reserved one is
      // kept for a reservation without a connector, so it is still free.
      (two
        ? c.status === OCPPStatus.Available || c.status === OCPPStatus.Reserved
        : c.status !== OCPPStatus.Charging),
  );
}

/** The connector type a 2.x ReserveNow asks for, if the topology says which
 *  types the station has; else the request's type is not looked at. */
export function heededConnectorType(
  cp: ChargePoint,
  asked: string | undefined,
): string | undefined {
  const { connectorCount } = cp.topology;
  const typed = Array.from({ length: connectorCount }, (_, i) => i + 1).some(
    (id) => cp.topology.specOf(id).connectorType !== undefined,
  );
  return typed ? asked : undefined;
}

const typesOf = (cp: ChargePoint, connectorIds: Iterable<number>) =>
  new Set(
    [...connectorIds].flatMap(
      (id) => cp.topology.specOf(id).connectorType ?? [],
    ),
  );

/**
 * The reservations that name no connector, against the EVSEs left for them: the
 * connector type each asks for, and by EVSE the types its free connectors have.
 * An EVSE with a reservation of its own is not left. `ignoreReservationId`, the
 * reservation a ReserveNow replaces, is left out.
 */
function unspecifiedDemand(cp: ChargePoint, ignoreReservationId?: number) {
  const held = cp.reservationManager
    .getAllReservations()
    .filter((r) => r.reservationId !== ignoreReservationId);
  const owned = reservedEvses(cp, held);
  const wanted = held
    .filter((r) => r.connectorId === 0)
    .map((r) => r.connectorType);
  const free = new Map<number, number[]>();
  for (const { id } of freeConnectors(cp)) {
    const evse = evseOf(cp, id);
    if (!owned.has(evse)) free.set(evse, [...(free.get(evse) ?? []), id]);
  }
  const evses = new Map(
    [...free].map(([evse, ids]) => [evse, typesOf(cp, ids)] as const),
  );
  return { wanted, evses };
}

const served = (
  wanted: readonly (string | undefined)[],
  evses: ReadonlyMap<number, ReadonlySet<string>>,
) => reservationsServed(wanted, [...evses.values()]);

/** How many reservations that name no connector have an EVSE with and without
 *  the EVSE of `connectorId`. */
function servedAround(
  cp: ChargePoint,
  connectorId: number,
  { wanted, evses }: ReturnType<typeof unspecifiedDemand>,
) {
  const evse = evseOf(cp, connectorId);
  const others = new Map(evses);
  others.delete(evse);
  const usable = [...cp.connectors.values()].filter(
    (c) =>
      evseOf(cp, c.id) === evse &&
      c.status !== OCPPStatus.Faulted &&
      c.availability === "Operative",
  );
  const types = typesOf(
    cp,
    usable.map((c) => c.id),
  );
  return {
    others,
    withIt: served(wanted, new Map(others).set(evse, types)),
    without: served(wanted, others),
  };
}

/**
 * The capacity rule of 1.6 §5.13 / 2.0.1 H01.FR.07, H01.FR.09, shared by
 * ReserveNow and the start of a session so both count the same way: whether a
 * reservation that names no connector is left without an EVSE once that of
 * `connectorId` is taken, and could have had this one.
 */
function neededByUnspecified(
  cp: ChargePoint,
  connectorId: number,
  ignoreReservationId?: number,
): boolean {
  const demand = unspecifiedDemand(cp, ignoreReservationId);
  const { withIt, without } = servedAround(cp, connectorId, demand);
  return withIt > without;
}

/**
 * Why a session of `idTag` on `connectorId` must be refused because of a
 * reservation, or `null` when it may go ahead (OCPP 1.6 §5.13: "SHALL refuse
 * charging for all incoming idTags on the reserved connector" except the
 * reserved one; 2.0.1 H03.FR.01/04/09). `parentOfTag` is the tag's parent id
 * or groupIdToken, when the station knows it.
 *
 * - `reservedForOther`: the connector holds a reservation that does not admit
 *   the tag; the reservation stays and the session does not start (#721,
 *   #711).
 * - `noConnectorLeft`: the session would take the last connector a
 *   reservation without a connector keeps for its owner (§5.13: "one connector
 *   remains available for the reserved idTag", H01.FR.07).
 */
export function startRefusalByReservation(
  cp: ChargePoint,
  connectorId: number,
  idTag: string,
  parentOfTag?: string,
): Extract<StartRefusal, "reservedForOther" | "noConnectorLeft"> | null {
  const manager = cp.reservationManager;
  const own = manager.reservationFor(connectorId, idTag, parentOfTag);
  if (own) {
    // One for any EVSE may not take the only one with another's type.
    if (own.connectorId !== 0) return null;
    const { others, withIt } = servedAround(
      cp,
      connectorId,
      unspecifiedDemand(cp),
    );
    const { wanted } = unspecifiedDemand(cp, own.reservationId);
    return served(wanted, others) < withIt - 1 ? "noConnectorLeft" : null;
  }
  if (manager.reservationOn(connectorId)) return "reservedForOther";
  return neededByUnspecified(cp, connectorId) ? "noConnectorLeft" : null;
}

/**
 * The connector whose state answers a reservation of `connectorId`: itself, or
 * on 2.x, where the EVSE is reserved, the one of the EVSE in use, else one that
 * is on offer.
 */
function asked(cp: ChargePoint, connectorId: number): Connector | undefined {
  const connectors = connectorsHeldWith(cp, connectorId);
  if (connectors.length < 2) return connectors[0];
  return (
    connectors.find((c) => takesEvse(c.record.facts)) ??
    connectors.find(
      (c) =>
        c.availability === "Operative" &&
        (c.status === OCPPStatus.Available || c.status === OCPPStatus.Reserved),
    ) ??
    connectors[0]
  );
}

/**
 * Why a ReserveNow cannot be accepted, or `null` when the station can take it.
 * `connectorId` 0 is a reservation that names no connector (1.6 connector 0,
 * 2.x without `evseId`). Everything here depends on the station only (the
 * reservation manager's own checks, an expired date or a taken connector, come
 * after), so a caller can run it before it spends an Authorize.req on the tag.
 *
 * Capacity (#595, H01.FR.04): the station keeps one connector available for
 * each reservation. With `free` the connectors that can still take a session,
 * `specific` those among them that hold their own reservation and `zero` the
 * reservations without a connector (the one this ReserveNow replaces is left
 * out of both), a ReserveNow without a connector needs
 * `free − specific − zero ≥ 1`, and one for connector `n` needs the connectors
 * other than `n` to still cover `zero`. Otherwise the answer is `Occupied`.
 *
 * A specific 2.x EVSE is `Occupied` whenever its status is not Available
 * (H01.FR.11: Reserved or Occupied, which on the wire covers a plugged cable
 * with no transaction too), unless it is Reserved by the very reservation this
 * ReserveNow replaces (H01.FR.02). 1.6 answers Occupied for Preparing,
 * Charging, SuspendedEV, SuspendedEVSE and Finishing (§5.13, §4.9) or a
 * transaction. Either is Occupied while another connector of the EVSE is in
 * use (#628).
 *
 * `connectorType` is the type a 2.x request asks for ({@link
 * heededConnectorType}): the EVSEs with it are the targeted ones (H01.FR.06),
 * and a station or an EVSE that has none of it answers `Rejected`.
 */
export function reserveNowRefusal(
  cp: ChargePoint,
  connectorId: number,
  reservationId: number,
  connectorType?: string,
): ReservationStatus | null {
  if (connectorId === 0 && !unspecifiedReservationsSupported(cp)) {
    return ReservationStatus.Rejected;
  }
  const ofType = [...cp.connectors.values()].filter(
    ({ id }) =>
      id !== 0 &&
      (connectorId === 0 || evseOf(cp, id) === evseOf(cp, connectorId)) &&
      (connectorType === undefined ||
        cp.topology.specOf(id).connectorType === connectorType),
  );
  if (connectorType !== undefined && ofType.length === 0) {
    return ReservationStatus.Rejected;
  }
  if (connectorId !== 0) {
    const connector = asked(cp, connectorId);
    if (!connector) return ReservationStatus.Rejected;
    if (connector.status === OCPPStatus.Faulted) {
      return ReservationStatus.Faulted;
    }
    // 1.6 §5.13: Occupied when the connector is occupied, which §4.9 defines
    // as Preparing, Charging, SuspendedEV, SuspendedEVSE or Finishing (the
    // status table has no Preparing → Reserved transition). A plugged-in
    // connector is Preparing since #453.
    if (
      !isOcpp2Version(cp.ocppVersion) &&
      (connector.status === OCPPStatus.Preparing ||
        connector.status === OCPPStatus.SuspendedEV ||
        connector.status === OCPPStatus.SuspendedEVSE ||
        connector.status === OCPPStatus.Finishing)
    ) {
      return ReservationStatus.Occupied;
    }
    if (
      connector.status === OCPPStatus.Charging ||
      connector.transaction ||
      evseTakenBy(cp, connectorId) !== undefined
    ) {
      return ReservationStatus.Occupied;
    }
    if (connector.availability !== "Operative") {
      return ReservationStatus.Unavailable;
    }
    if (isOcpp2Version(cp.ocppVersion)) {
      if (connector.status === OCPPStatus.Unavailable) {
        return ReservationStatus.Unavailable;
      }
      const ownReplaced =
        connector.status === OCPPStatus.Reserved &&
        cp.reservationManager.reservationOn(connectorId)?.reservationId ===
          reservationId;
      if (connector.status !== OCPPStatus.Available && !ownReplaced) {
        return ReservationStatus.Occupied;
      }
    }
  } else {
    if (
      ofType.length > 0 &&
      ofType.every((c) => c.status === OCPPStatus.Faulted)
    ) {
      return ReservationStatus.Faulted;
    }
    const usable = ofType.filter((c) => c.status !== OCPPStatus.Faulted);
    if (
      usable.length > 0 &&
      usable.every((c) => c.availability !== "Operative")
    ) {
      return ReservationStatus.Unavailable;
    }
  }

  // A reservation without a connector needs one of the spare connectors; a
  // specific reservation takes its own connector and leaves the rest to
  // `zero`.
  if (connectorId !== 0) {
    return neededByUnspecified(cp, connectorId, reservationId)
      ? ReservationStatus.Occupied
      : null;
  }
  const { wanted, evses } = unspecifiedDemand(cp, reservationId);
  return served([...wanted, connectorType], evses) > served(wanted, evses)
    ? null
    : ReservationStatus.Occupied;
}

/** The connectors that showed the ended reservation of `connectorId` go back to
 *  what they show when free. */
export function releaseReserved(cp: ChargePoint, connectorId: number): void {
  for (const { id, status } of connectorsHeldWith(cp, connectorId)) {
    if (status === OCPPStatus.Reserved) {
      cp.updateConnectorStatus(id, cp.statusWhenFree(id));
    }
  }
}

/** Stations being synced, and the connectors each marked Reserved itself. */
const syncing = new WeakSet<ChargePoint>();
const markedReserved = new WeakMap<ChargePoint, Set<number>>();

/**
 * OCPP 2.x H01.FR.20: the reservations without an EVSE show on the wire only
 * when they use up the free EVSEs. While there are as many such reservations
 * as EVSEs that are Available (and not reserved for themselves), every one of
 * those EVSEs reports Reserved, and with a connector type when they equal the
 * EVSEs with that type (H01.FR.24); as soon as an EVSE is free for anyone again,
 * the EVSEs this marked go back to Available. Run after every change of a
 * reservation or a connector status; it settles (the second run changes
 * nothing). "If an EVSE is reserved, all of its connectors are reported as
 * reserved" (H01.FR.23): one that becomes Available on an EVSE with a reservation
 * of its own is marked too. OCPP 1.6 leaves the connectors' status alone for a connector-0
 * reservation (#595), so this does nothing there.
 */
export function syncUnspecifiedReservations(cp: ChargePoint): void {
  if (!isOcpp2Version(cp.ocppVersion) || syncing.has(cp)) return;
  syncing.add(cp);
  try {
    const held = cp.reservationManager.getAllReservations();
    const owned = reservedEvses(cp, held);
    const marked = markedReserved.get(cp) ?? new Set<number>();
    markedReserved.set(cp, marked);
    for (const { connectorId } of held) {
      const members =
        connectorId === 0 ? [] : connectorsHeldWith(cp, connectorId);
      if (members.length < 2) continue;
      for (const { id, status } of members) {
        if (status === OCPPStatus.Available) {
          cp.updateConnectorStatus(id, OCPPStatus.Reserved);
        }
        marked.add(id);
      }
    }
    // A session takes the EVSE: its other connectors are free for nobody, and
    // on 2.x show Available (G01.FR.08).
    for (const id of [...marked]) {
      if (evseTakenBy(cp, id) !== undefined) release(cp, id, marked, owned);
    }
    // The EVSEs the reservations without one cannot do without.
    const { wanted, evses } = unspecifiedDemand(cp);
    const all = served(wanted, evses);
    const kept = new Set(
      [...evses.keys()].filter((evse) => {
        const others = new Map(evses);
        others.delete(evse);
        return served(wanted, others) < all;
      }),
    );
    for (const connector of freeConnectors(cp)) {
      if (!kept.has(evseOf(cp, connector.id))) continue;
      if (connector.status === OCPPStatus.Available) {
        cp.updateConnectorStatus(connector.id, OCPPStatus.Reserved);
      }
      if (connector.status === OCPPStatus.Reserved) marked.add(connector.id);
    }
    // While some are kept, one that is not free now keeps its mark.
    for (const id of [...marked]) {
      const evse = evseOf(cp, id);
      if (kept.size === 0 || (evses.has(evse) && !kept.has(evse))) {
        release(cp, id, marked, owned);
      }
    }
  } finally {
    syncing.delete(cp);
  }
}

/** Takes the mark and the status off a connector, unless its EVSE has a
 *  reservation of its own. */
function release(
  cp: ChargePoint,
  id: number,
  marked: Set<number>,
  owned: ReadonlySet<number>,
): void {
  if (owned.has(evseOf(cp, id))) return;
  marked.delete(id);
  if (cp.getConnector(id)?.status === OCPPStatus.Reserved) {
    cp.updateConnectorStatus(id, cp.statusWhenFree(id));
  }
}
