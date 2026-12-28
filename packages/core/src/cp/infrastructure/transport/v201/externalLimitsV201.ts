import type {
  ClearedChargingLimitRequest as ClearedChargingLimitRequestV201,
  NotifyChargingLimitRequest as NotifyChargingLimitRequestV201,
} from "@open-ocpp-stack/ocpp-ts/model/v201";
import type { ChargingProfileType as ReportChargingProfileType } from "@open-ocpp-stack/ocpp-ts/model/v201";
import type { ChargePoint } from "../../../domain/charge-point/ChargePoint";
import {
  DEFAULT_LIMIT_KIND,
  EXTERNAL_LIMIT_KINDS,
  peekExternalLimits,
  whenExternalLimits,
  type ExternalLimitChangeReason,
  type ExternalLimitKind,
  type ExternalLimitLease,
  type ExternalLimitStore,
} from "../../../domain/charge-point/ExternalLimitStore";
import type { TransactionUpdateOptions } from "../../../domain/connector/Transaction";
import type { Logger } from "../../../shared/Logger";
import { LogType } from "../../../shared/Logger";
import type { V201Action, V201RequestPayload } from "./inboundRegistryV201";

/**
 * OCPP 2.x reporting of the external limit leases (#931, UC-05; 2.0.1 Part 2
 * K11, K12, K13). The leases themselves (`ExternalLimitStore`) are
 * protocol-agnostic and cap the connector whatever this module does; this
 * module only tells the CSMS, and only while
 * `SmartChargingCtrlr.ExternalControlSignalsEnabled` is true.
 *
 * The leases of one connector are grouped by their `limitSource` (the
 * `chargingLimitSource` the CSMS sees); a group's limit is the tightest of
 * its leases. Per group:
 * - it appears, or its limit changes by more than `LimitChangeSignificance`
 *   percent: NotifyChargingLimit (K11.FR.02, K12.FR.02), with the limit as a
 *   schedule when `NotifyChargingLimitWithSchedules` is true (K11.FR.03,
 *   K12.FR.03). Never `CSO` (K11.FR.05, K12.FR.04): the store refuses it.
 * - it disappears (clear, or a lease ran out without `onExpiry`):
 *   ClearedChargingLimit (K13.FR.02).
 * Then, with a transaction running on the connector, a change of its bound
 * (the rate the station charges at most) by more than
 * `LimitChangeSignificance` percent sends TransactionEvent(Updated,
 * ChargingRateChanged) (K11.FR.04, K13.FR.03).
 *
 * A change that is not significant is not reported, and the last reported
 * value stays the baseline, so small steps add up until one is reported.
 */

/** What the reporter needs of the 2.x message handler. */
export interface ExternalLimitsV201Host {
  sendStationCall(action: V201Action, payload: V201RequestPayload): void;
  sendTransactionUpdate(
    connectorId: number,
    options: TransactionUpdateOptions,
  ): void;
}

/** A group's limit: the tightest W and the tightest A of its leases. */
export interface ExternalLimitGroup {
  readonly limitSource: ExternalLimitKind;
  readonly maxPowerW?: number;
  readonly maxCurrentA?: number;
  readonly gridCritical: boolean;
  /** Latest `setAt` of its leases (simulation-clock epoch ms). */
  readonly since: number;
  /** Earliest lease end, `null` when every lease holds until cleared. */
  readonly until: number | null;
}

function configuration(chargePoint: ChargePoint) {
  return chargePoint.configuration;
}

/** `SmartChargingCtrlr.ExternalControlSignalsEnabled`. */
export function externalControlSignalsEnabled(
  chargePoint: ChargePoint,
): boolean {
  return (
    configuration(chargePoint).getBoolean("ExternalControlSignalsEnabled") ===
    true
  );
}

/** `SmartChargingCtrlr.LimitChangeSignificance` in percent; 0 when unset or
 *  not a number (every change is then significant). */
export function limitChangeSignificance(chargePoint: ChargePoint): number {
  const raw = configuration(chargePoint).getString("LimitChangeSignificance");
  const value = raw === undefined ? NaN : Number(raw);
  return Number.isFinite(value) && value > 0 ? value : 0;
}

/**
 * Whether `next` differs from `previous` by more than `significance` percent
 * of `previous` (SC.03). `undefined` and `Infinity` mean "no limit": a limit
 * that appears or disappears is always significant.
 */
export function isSignificantChange(
  previous: number | undefined,
  next: number | undefined,
  significance: number,
): boolean {
  const p =
    previous === undefined || !Number.isFinite(previous) ? null : previous;
  const n = next === undefined || !Number.isFinite(next) ? null : next;
  if (p === null || n === null) return p !== n;
  if (p === n) return false;
  if (p === 0) return true;
  return (Math.abs(n - p) / Math.abs(p)) * 100 > significance;
}

/** The groups of a connector's active leases, in `EXTERNAL_LIMIT_KINDS`
 *  order. */
export function groupsOf(
  leases: readonly ExternalLimitLease[],
): ExternalLimitGroup[] {
  const groups: ExternalLimitGroup[] = [];
  for (const kind of EXTERNAL_LIMIT_KINDS) {
    const members = leases.filter(
      (l) => (l.limitSource ?? DEFAULT_LIMIT_KIND) === kind,
    );
    if (members.length === 0) continue;
    const minOf = (values: (number | undefined)[]) => {
      const defined = values.filter((v): v is number => v !== undefined);
      return defined.length > 0 ? Math.min(...defined) : undefined;
    };
    const maxPowerW = minOf(members.map((l) => l.maxPowerW));
    const maxCurrentA = minOf(members.map((l) => l.maxCurrentA));
    const ends = members
      .map((l) => l.validUntil)
      .filter((v): v is number => v !== null);
    groups.push({
      limitSource: kind,
      ...(maxPowerW !== undefined ? { maxPowerW } : {}),
      ...(maxCurrentA !== undefined ? { maxCurrentA } : {}),
      gridCritical: members.some((l) => l.gridCritical === true),
      since: Math.max(...members.map((l) => l.setAt)),
      until: ends.length > 0 ? Math.min(...ends) : null,
    });
  }
  return groups;
}

/** The negative id of a group's ChargingStationExternalConstraints profile
 *  (K11.FR.06 / K12.FR.05 recommend negative ids): unique per EVSE and
 *  source. */
export function externalProfileId(
  evseId: number,
  kind: ExternalLimitKind,
): number {
  return -(
    evseId * EXTERNAL_LIMIT_KINDS.length +
    EXTERNAL_LIMIT_KINDS.indexOf(kind) +
    1
  );
}

type Schedule = ReportChargingProfileType["chargingSchedule"][number];

/** A group's limit as charging schedules: one constant period per unit the
 *  group caps (W first, then A), from `since`, for as long as the earliest
 *  lease of the group lasts. */
export function schedulesOf(
  group: ExternalLimitGroup,
  scheduleId: number,
): [Schedule, ...Schedule[]] {
  const startSchedule = new Date(group.since).toISOString();
  const duration =
    group.until === null
      ? undefined
      : Math.max(1, Math.ceil((group.until - group.since) / 1000));
  const one = (id: number, unit: "W" | "A", limit: number): Schedule => ({
    id,
    startSchedule,
    ...(duration !== undefined ? { duration } : {}),
    chargingRateUnit: unit,
    chargingSchedulePeriod: [{ startPeriod: 0, limit }],
  });
  const out: Schedule[] = [];
  if (group.maxPowerW !== undefined) {
    out.push(one(scheduleId, "W", group.maxPowerW));
  }
  if (group.maxCurrentA !== undefined) {
    // A second schedule of the same profile needs its own id.
    out.push(
      one(
        out.length === 0 ? scheduleId : scheduleId - 1_000_000,
        "A",
        group.maxCurrentA,
      ),
    );
  }
  return out as [Schedule, ...Schedule[]];
}

function evseIdOf(chargePoint: ChargePoint, connectorId: number): number {
  return chargePoint.topology.evseOf(connectorId) ?? connectorId;
}

/**
 * The ChargingStationExternalConstraints profiles of the active external
 * limits (K11.FR.06, K12.FR.05), for GetChargingProfiles: one per EVSE and
 * source, each reported with its own `chargingLimitSource`. Empty while
 * `ExternalControlSignalsEnabled` is false or no limit is set.
 */
export function externalConstraintProfilesV201(chargePoint: ChargePoint): {
  evseId: number;
  limitSource: ExternalLimitKind;
  profile: ReportChargingProfileType;
}[] {
  const store = peekExternalLimits(chargePoint);
  if (!store || !externalControlSignalsEnabled(chargePoint)) return [];
  const byConnector = new Map<number, ExternalLimitLease[]>();
  for (const lease of store.list()) {
    const list = byConnector.get(lease.connectorId) ?? [];
    list.push(lease);
    byConnector.set(lease.connectorId, list);
  }
  const out: ReturnType<typeof externalConstraintProfilesV201> = [];
  for (const [connectorId, leases] of byConnector) {
    const evseId = evseIdOf(chargePoint, connectorId);
    for (const group of groupsOf(leases)) {
      const id = externalProfileId(evseId, group.limitSource);
      out.push({
        evseId,
        limitSource: group.limitSource,
        profile: {
          id,
          stackLevel: 0,
          chargingProfilePurpose: "ChargingStationExternalConstraints",
          chargingProfileKind: "Absolute",
          chargingSchedule: schedulesOf(
            group,
            id,
          ) as ReportChargingProfileType["chargingSchedule"],
        } satisfies ReportChargingProfileType,
      });
    }
  }
  return out;
}

/** What was last reported for one connector. */
interface Reported {
  /** By source: the group as last notified. */
  groups: Map<ExternalLimitKind, ExternalLimitGroup>;
  /** The external cap (W) the last reported charging rate was bound by. */
  externalCapW: number;
}

export class ExternalLimitReporterV201 {
  private readonly reported = new Map<number, Reported>();

  constructor(
    private readonly chargePoint: ChargePoint,
    private readonly store: ExternalLimitStore,
    private readonly host: ExternalLimitsV201Host,
    private readonly logger: Logger,
  ) {}

  onChange(connectorId: number, reason: ExternalLimitChangeReason): void {
    if (!externalControlSignalsEnabled(this.chargePoint)) {
      // Nothing was reported while off: start from scratch when on again.
      this.reported.clear();
      return;
    }
    const connector = this.chargePoint.getConnector(connectorId);
    if (!connector) return;
    const significance = limitChangeSignificance(this.chargePoint);
    const evseId = evseIdOf(this.chargePoint, connectorId);
    const state: Reported = this.reported.get(connectorId) ?? {
      groups: new Map(),
      externalCapW: Infinity,
    };
    this.reported.set(connectorId, state);

    const current = new Map(
      groupsOf(this.store.list(connectorId)).map((g) => [g.limitSource, g]),
    );
    for (const kind of EXTERNAL_LIMIT_KINDS) {
      const before = state.groups.get(kind);
      const after = current.get(kind);
      if (before && !after) {
        state.groups.delete(kind);
        this.host.sendStationCall("ClearedChargingLimit", {
          chargingLimitSource: kind,
          evseId,
        } satisfies ClearedChargingLimitRequestV201);
        continue;
      }
      if (!after) continue;
      const significant =
        !before ||
        before.gridCritical !== after.gridCritical ||
        isSignificantChange(before.maxPowerW, after.maxPowerW, significance) ||
        isSignificantChange(
          before.maxCurrentA,
          after.maxCurrentA,
          significance,
        );
      if (!significant) continue;
      state.groups.set(kind, after);
      this.host.sendStationCall(
        "NotifyChargingLimit",
        this.notifyPayload(evseId, after),
      );
    }

    const point = connector.operatingPoint();
    const transaction = connector.transaction;
    const running = !!transaction && transaction.stopTime === null;
    if (running) {
      const previousRate = Math.min(
        point.scheduleLimitW,
        point.chargerCapW,
        state.externalCapW,
      );
      if (!isSignificantChange(previousRate, point.boundW, significance)) {
        return;
      }
      this.logger.info(
        `[v2.0.1] external limit ${reason} on connector ${connectorId}: charging rate ${previousRate} W -> ${point.boundW} W`,
        LogType.TRANSACTION,
      );
      this.host.sendTransactionUpdate(connectorId, {
        triggerReason: "ChargingRateChanged",
      });
    }
    state.externalCapW = point.externalCapW;
    if (state.groups.size === 0 && !Number.isFinite(state.externalCapW)) {
      this.reported.delete(connectorId);
    }
  }

  private notifyPayload(
    evseId: number,
    group: ExternalLimitGroup,
  ): NotifyChargingLimitRequestV201 {
    const withSchedules =
      configuration(this.chargePoint).getBoolean(
        "NotifyChargingLimitWithSchedules",
      ) === true;
    return {
      chargingLimit: {
        chargingLimitSource: group.limitSource,
        ...(group.gridCritical ? { isGridCritical: true } : {}),
      },
      evseId,
      ...(withSchedules
        ? {
            chargingSchedule: schedulesOf(
              group,
              externalProfileId(evseId, group.limitSource),
            ),
          }
        : {}),
    };
  }
}

/**
 * Attach the reporting to a 2.x station: once its external limit store
 * exists (the first `electrical.limit.set` creates it), every change of a
 * connector's limits goes through {@link ExternalLimitReporterV201}. A
 * station nobody limits gets no store and no listener.
 */
export function watchExternalLimitsV201(
  chargePoint: ChargePoint,
  logger: Logger,
  host: ExternalLimitsV201Host,
): void {
  // Handler unit tests pass stand-ins without connectors or a clock.
  if (!chargePoint?.connectors || !chargePoint.clock) return;
  whenExternalLimits(chargePoint, (store) => {
    const reporter = new ExternalLimitReporterV201(
      chargePoint,
      store,
      host,
      logger,
    );
    store.onChange((connectorId, reason) =>
      reporter.onChange(connectorId, reason),
    );
  });
}
