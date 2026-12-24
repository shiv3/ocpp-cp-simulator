/**
 * The charging-profile limit in force for a sample, rebuilt from the profiles
 * the trace shows the station accepted (SetChargingProfile, a profile sent with
 * RemoteStartTransaction / RequestStartTransaction, ClearChargingProfile).
 *
 * The subset evaluated (anything else is "unknown", never a pass):
 * - kinds Absolute (startSchedule, else the time the profile was set),
 *   Relative (from the transaction start) and Recurring Daily / Weekly;
 * - validFrom / validTo (2.0.1 K01.FR.10) and the schedule duration
 *   (K01.FR.11, K01.FR.12);
 * - per purpose the highest stackLevel in force (1.6 §3.13.2; 2.0.1
 *   K01.FR.17), a connector's own profile before connector 0's at the same
 *   level (1.6 §3.13.1 TxDefaultProfile; 2.0.1 K01.FR.14, K01.FR.15);
 * - TxProfile over TxDefaultProfile, and the lower of that and the station
 *   maximum (1.6 §3.13.1, §3.13.3). The station maximum is the limit of all
 *   connectors combined; it is checked per connector, which is necessary but
 *   not sufficient on a multi-connector station;
 * - a TxProfile holds for one transaction only (1.6 §3.13.1 TxProfile; 2.0.1
 *   K01.FR.03, K01.FR.04): its transactionId, else the one running when it
 *   was set, else (sent with a remote start) the next one started there.
 * A profile with the same id, or the same target, purpose and stackLevel,
 * replaces the installed one (1.6 §3.13.2; 2.0.1 K01.FR.05).
 */
import { asObject, timeOf, type ProfileChange, type Session } from "./session";

export interface Limit {
  readonly purpose: string;
  readonly unit: "A" | "W";
  readonly limit: number;
  /** Phases of the period (numberPhases), default 3. */
  readonly phases: number;
  readonly ref: ProfileChange["ref"];
}

/** `null`: no profile of the purpose in force. `"unknown"`: cannot tell. */
type PurposeLimit = Limit | null | "unknown";

interface Installed {
  readonly change: Extract<ProfileChange, { kind: "set" }>;
  readonly id?: number;
  readonly purpose: string;
  readonly stackLevel: number;
  readonly target: number;
  /** Transaction a TxProfile is bound to, once known. */
  readonly boundTx?: string;
}

export interface TxInfo {
  /** The key samples carry (see Session.tx16). */
  readonly id: string;
  /** transactionId on the wire. */
  readonly wireId: string;
  readonly connectorId: number;
  readonly startIndex: number;
  readonly startTime?: number;
  readonly endIndex?: number;
}

const num = (v: unknown) =>
  typeof v === "number" && Number.isFinite(v) ? v : undefined;

export function transactionsOf(session: Session): TxInfo[] {
  const out: TxInfo[] = [];
  for (const tx of session.tx16.values()) {
    if (!tx.start) continue;
    out.push({
      id: tx.key,
      wireId: tx.id,
      connectorId: tx.connectorId ?? 0,
      startIndex: tx.start.index,
      ...(tx.startTime !== undefined ? { startTime: tx.startTime } : {}),
      ...(tx.stops[0] ? { endIndex: tx.stops[0].index } : {}),
    });
  }
  for (const tx of session.tx2.values()) {
    const first = tx.events[0];
    if (!first) continue;
    const started = tx.events.find((e) => e.eventType === "Started");
    const ended = tx.events.find((e) => e.eventType === "Ended");
    out.push({
      id: tx.id,
      wireId: tx.id,
      connectorId: tx.evseId ?? 0,
      startIndex: first.ref.index,
      ...(started?.time !== undefined ? { startTime: started.time } : {}),
      ...(ended ? { endIndex: ended.ref.index } : {}),
    });
  }
  return out;
}

const PURPOSES_MAX = [
  "ChargePointMaxProfile",
  "ChargingStationMaxProfile",
  "ChargingStationExternalConstraints",
];

function scheduleOf(
  profile: Record<string, unknown>,
): Record<string, unknown> | undefined {
  const s = profile.chargingSchedule;
  return Array.isArray(s) ? asObject(s[0]) : asObject(s);
}

function periodsOf(schedule: Record<string, unknown>) {
  const raw = Array.isArray(schedule.chargingSchedulePeriod)
    ? schedule.chargingSchedulePeriod
    : [];
  return raw
    .map((p) => asObject(p))
    .filter((p): p is Record<string, unknown> => p !== undefined)
    .map((p) => ({
      start: num(p.startPeriod) ?? 0,
      limit: num(p.limit),
      phases: num(p.numberPhases) ?? 3,
    }))
    .sort((a, b) => a.start - b.start);
}

/** True when the limit does not depend on time (one period from 0, no bounds). */
function timeInvariant(profile: Record<string, unknown>): boolean {
  const schedule = scheduleOf(profile);
  if (!schedule) return false;
  const periods = periodsOf(schedule);
  return (
    periods.length === 1 &&
    periods[0].start === 0 &&
    schedule.duration === undefined &&
    profile.validFrom === undefined &&
    profile.validTo === undefined
  );
}

/** Limit of one installed profile at `time` (ms), null when not in force, "unknown" when it cannot tell. */
function limitAt(
  inst: Installed,
  time: number | undefined,
  tx: TxInfo | undefined,
): Limit | null | "unknown" {
  const profile = inst.change.profile;
  const schedule = scheduleOf(profile);
  if (!schedule) return "unknown";
  const unit =
    schedule.chargingRateUnit === "A"
      ? "A"
      : schedule.chargingRateUnit === "W"
        ? "W"
        : undefined;
  if (!unit) return "unknown";
  const periods = periodsOf(schedule);
  const make = (p: (typeof periods)[number]): Limit | "unknown" =>
    p.limit === undefined
      ? "unknown"
      : {
          purpose: inst.purpose,
          unit,
          limit: p.limit,
          phases: p.phases,
          ref: inst.change.ref,
        };
  if (time === undefined) {
    return timeInvariant(profile) ? make(periods[0]) : "unknown";
  }
  const validFrom = timeOf(profile.validFrom);
  const validTo = timeOf(profile.validTo);
  if (validFrom !== undefined && time < validFrom) return null;
  if (validTo !== undefined && time >= validTo) return null;
  const kind = profile.chargingProfileKind;
  let start: number | undefined;
  if (kind === "Absolute") {
    start = timeOf(schedule.startSchedule) ?? inst.change.time;
  } else if (kind === "Relative") {
    start = tx?.startTime;
  } else if (kind === "Recurring") {
    const origin = timeOf(schedule.startSchedule);
    const period =
      profile.recurrencyKind === "Daily"
        ? 86_400_000
        : profile.recurrencyKind === "Weekly"
          ? 604_800_000
          : undefined;
    if (origin === undefined || period === undefined) return "unknown";
    start = origin + Math.floor((time - origin) / period) * period;
  }
  if (start === undefined)
    return timeInvariant(profile) ? make(periods[0]) : "unknown";
  const elapsed = (time - start) / 1000;
  if (elapsed < 0) return null;
  const duration = num(schedule.duration);
  if (duration !== undefined && elapsed >= duration) return null;
  let current: (typeof periods)[number] | undefined;
  for (const p of periods) if (p.start <= elapsed) current = p;
  return current ? make(current) : null;
}

/** Replays the accepted profile changes up to `index` / `time`. */
function installedAt(
  session: Session,
  txs: readonly TxInfo[],
  index: number,
  time: number | undefined,
): Installed[] {
  let installed: Installed[] = [];
  for (const change of session.profiles) {
    const before =
      time !== undefined && change.time !== undefined
        ? change.time <= time
        : change.ref.index < index;
    if (!before) break;
    if (change.kind === "clear") {
      installed = installed.filter((i) => {
        if (change.id !== undefined) return i.id !== change.id;
        if (change.target !== undefined && i.target !== change.target)
          return true;
        if (change.purpose !== undefined && i.purpose !== change.purpose)
          return true;
        if (
          change.stackLevel !== undefined &&
          i.stackLevel !== change.stackLevel
        )
          return true;
        return false;
      });
      continue;
    }
    const p = change.profile;
    const id = num(p.chargingProfileId) ?? num(p.id);
    const purpose =
      typeof p.chargingProfilePurpose === "string"
        ? p.chargingProfilePurpose
        : "";
    const stackLevel = num(p.stackLevel) ?? 0;
    const purposeOf = change.withRemoteStart ? "TxProfile" : purpose;
    let boundTx: string | undefined;
    if (purposeOf === "TxProfile") {
      const explicit = p.transactionId;
      if (explicit !== undefined) {
        const named = txs
          .filter(
            (t) =>
              t.wireId === String(explicit) && t.startIndex < change.ref.index,
          )
          .sort((a, b) => b.startIndex - a.startIndex)[0];
        boundTx = named?.id ?? String(explicit);
      } else if (change.withRemoteStart) {
        boundTx = txs
          .filter(
            (t) =>
              t.connectorId === change.target &&
              t.startIndex > change.ref.index,
          )
          .sort((a, b) => a.startIndex - b.startIndex)[0]?.id;
      } else {
        boundTx = txs.find(
          (t) =>
            t.connectorId === change.target &&
            t.startIndex < change.ref.index &&
            (t.endIndex === undefined || t.endIndex > change.ref.index),
        )?.id;
      }
    }
    installed = installed.filter(
      (i) =>
        !(id !== undefined && i.id === id) &&
        !(
          i.target === change.target &&
          i.purpose === purposeOf &&
          i.stackLevel === stackLevel
        ),
    );
    installed.push({
      change,
      ...(id !== undefined ? { id } : {}),
      purpose: purposeOf,
      stackLevel,
      target: change.target,
      ...(boundTx !== undefined ? { boundTx } : {}),
    });
  }
  return installed;
}

function purposeLimit(
  installed: readonly Installed[],
  purposes: readonly string[],
  connectorId: number,
  time: number | undefined,
  tx: TxInfo | undefined,
): PurposeLimit {
  const candidates = installed
    .filter((i) => purposes.includes(i.purpose))
    .filter((i) => i.target === connectorId || i.target === 0)
    .filter(
      (i) =>
        i.purpose !== "TxProfile" || (tx !== undefined && i.boundTx === tx.id),
    )
    .sort(
      (a, b) =>
        b.stackLevel - a.stackLevel ||
        (a.target === 0 ? 1 : 0) - (b.target === 0 ? 1 : 0),
    );
  for (const c of candidates) {
    const l = limitAt(c, time, tx);
    if (l === "unknown") return "unknown";
    if (l !== null) return l;
  }
  return null;
}

export interface LimitsInForce {
  readonly limits: readonly Limit[];
  /** A purpose whose limit could not be told. */
  readonly unknown: boolean;
}

/** The profile limits for a sample of `connectorId` at `index` / `time`. */
export function limitsInForce(
  session: Session,
  txs: readonly TxInfo[],
  connectorId: number,
  transactionId: string | undefined,
  index: number,
  time: number | undefined,
): LimitsInForce {
  if (session.profiles.length === 0) return { limits: [], unknown: false };
  const installed = installedAt(session, txs, index, time);
  const tx = txs.find((t) => t.id === transactionId);
  const out: Limit[] = [];
  let unknown = false;
  const add = (l: PurposeLimit) => {
    if (l === "unknown") unknown = true;
    else if (l !== null) out.push(l);
  };
  for (const purpose of PURPOSES_MAX)
    add(purposeLimit(installed, [purpose], connectorId, time, tx));
  const txLimit = purposeLimit(installed, ["TxProfile"], connectorId, time, tx);
  add(
    txLimit === null
      ? purposeLimit(installed, ["TxDefaultProfile"], connectorId, time, tx)
      : txLimit,
  );
  return { limits: out, unknown };
}
