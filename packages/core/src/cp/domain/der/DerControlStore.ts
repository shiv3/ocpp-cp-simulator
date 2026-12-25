/**
 * OCPP 2.1 block R (DER Control) state: the controls set with SetDERControl,
 * their supersession and expiry. Pure domain code with no clock; every method
 * takes the station time as `nowMs`.
 *
 * Simplification: a new scheduled control is compared against every stored,
 * not superseded scheduled control of the same type, whatever their time
 * windows are. The specification does not say whether only overlapping
 * windows matter.
 */

import { StationState } from "../services/StationState";
import {
  normalizeDerControls,
  type DerControlValue,
} from "../../../station-kernel/v2x";

export type DerControlType =
  | "EnterService"
  | "FreqDroop"
  | "FreqWatt"
  | "FixedPFAbsorb"
  | "FixedPFInject"
  | "FixedVar"
  | "Gradients"
  | "HFMustTrip"
  | "HFMayTrip"
  | "HVMustTrip"
  | "HVMomCess"
  | "HVMayTrip"
  | "LimitMaxDischarge"
  | "LFMustTrip"
  | "LVMustTrip"
  | "LVMomCess"
  | "LVMayTrip"
  | "PowerMonitoringMustTrip"
  | "VoltVar"
  | "VoltWatt"
  | "WattPF"
  | "WattVar";

export const DER_CONTROL_TYPES: readonly DerControlType[] = [
  "EnterService",
  "FreqDroop",
  "FreqWatt",
  "FixedPFAbsorb",
  "FixedPFInject",
  "FixedVar",
  "Gradients",
  "HFMustTrip",
  "HFMayTrip",
  "HVMustTrip",
  "HVMomCess",
  "HVMayTrip",
  "LimitMaxDischarge",
  "LFMustTrip",
  "LVMustTrip",
  "LVMomCess",
  "LVMayTrip",
  "PowerMonitoringMustTrip",
  "VoltVar",
  "VoltWatt",
  "WattPF",
  "WattVar",
];

/** The request field that carries the control of a type (R04.FR.16). */
export type DerControlField =
  | "curve"
  | "enterService"
  | "fixedPFAbsorb"
  | "fixedPFInject"
  | "fixedVar"
  | "freqDroop"
  | "gradient"
  | "limitMaxDischarge";

const DER_CONTROL_FIELDS: readonly DerControlField[] = [
  "curve",
  "enterService",
  "fixedPFAbsorb",
  "fixedPFInject",
  "fixedVar",
  "freqDroop",
  "gradient",
  "limitMaxDischarge",
];

/** R04.FR.16: the control field that matches a control type. */
export function derControlFieldOf(type: DerControlType): DerControlField {
  switch (type) {
    case "FixedPFAbsorb":
      return "fixedPFAbsorb";
    case "FixedPFInject":
      return "fixedPFInject";
    case "FixedVar":
      return "fixedVar";
    case "LimitMaxDischarge":
      return "limitMaxDischarge";
    case "FreqDroop":
      return "freqDroop";
    case "EnterService":
      return "enterService";
    case "Gradients":
      return "gradient";
    default:
      return "curve";
  }
}

export interface StoredDerControl extends DerControlValue {
  readonly controlType: DerControlType;
  readonly field: DerControlField;
}

type Writable<T> = { -readonly [K in keyof T]: T[K] };

export type DerStatus = "Accepted" | "Rejected" | "NotSupported" | "NotFound";

export interface DerSetRequest {
  isDefault: boolean;
  controlId: string;
  controlType: string;
  [field: string]: unknown;
}

export interface DerEdge {
  controlId: string;
  started: boolean;
  atMs: number;
  supersededIds?: string[];
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/**
 * The DER controls of a station: a window onto the `derControls` slice of its
 * state, so nothing is kept here and the controls go with the station.
 */
export class DerControlStore {
  readonly supportedTypes: readonly DerControlType[];

  constructor(
    supportedTypes: readonly DerControlType[],
    private readonly station: StationState = new StationState(),
  ) {
    this.supportedTypes = supportedTypes;
  }

  private get controls(): readonly StoredDerControl[] {
    return (this.station.get("derControls")?.controls ??
      []) as readonly StoredDerControl[];
  }

  private set controls(list: readonly StoredDerControl[]) {
    this.station.put("derControls", normalizeDerControls(list, this.started));
  }

  /** Ids for which a start edge was emitted (so the stop edge follows). */
  private get started(): readonly string[] {
    return this.station.get("derControls")?.started ?? [];
  }

  private markStarted(id: string): void {
    this.station.put(
      "derControls",
      normalizeDerControls(this.controls, [
        ...this.started.filter((s) => s !== id),
        id,
      ]),
    );
  }

  private unmarkStarted(id: string): void {
    this.station.put(
      "derControls",
      normalizeDerControls(
        this.controls,
        this.started.filter((s) => s !== id),
      ),
    );
  }

  private supersede(ids: readonly string[]): void {
    this.controls = this.controls.map((c) =>
      ids.includes(c.controlId) ? { ...c, isSuperseded: true } : c,
    );
  }

  private isSupported(type: string): type is DerControlType {
    return (this.supportedTypes as readonly string[]).includes(type);
  }

  private static endMs(c: StoredDerControl): number {
    return c.startMs !== undefined && c.durationSeconds !== undefined
      ? c.startMs + c.durationSeconds * 1000
      : Number.POSITIVE_INFINITY;
  }

  private static isStarted(c: StoredDerControl, nowMs: number): boolean {
    return (
      !c.isDefault &&
      c.startMs !== undefined &&
      c.startMs <= nowMs &&
      nowMs < DerControlStore.endMs(c)
    );
  }

  /** R04.FR.10: controls past startTime + duration are deleted. */
  private dropExpired(nowMs: number): void {
    const kept = this.controls.filter(
      (c) => c.isDefault || nowMs < DerControlStore.endMs(c),
    );
    if (kept.length !== this.controls.length) this.controls = kept;
  }

  set(
    request: DerSetRequest,
    nowMs: number,
  ): { status: DerStatus; supersededIds?: string[] } {
    this.dropExpired(nowMs);
    // R04.FR.01
    if (!this.isSupported(request.controlType)) {
      return { status: "NotSupported" };
    }
    const type = request.controlType;
    const field = derControlFieldOf(type);
    // R04.FR.17: exactly one control field, and the one matching the type.
    const present = DER_CONTROL_FIELDS.filter(
      (f) => request[f] !== undefined && request[f] !== null,
    );
    const body = request[field];
    if (present.length !== 1 || present[0] !== field || !isRecord(body)) {
      return { status: "Rejected" };
    }
    const isDefault = request.isDefault === true;
    const hasStart = body.startTime !== undefined;
    const hasDuration = body.duration !== undefined;
    // R04.FR.13
    if (isDefault && (hasStart || hasDuration)) return { status: "Rejected" };
    // R04.FR.15
    if (!isDefault && (type === "EnterService" || type === "Gradients")) {
      return { status: "Rejected" };
    }
    const priority = typeof body.priority === "number" ? body.priority : 0;
    let startMs: number | undefined;
    if (!isDefault) {
      const parsed =
        typeof body.startTime === "string" ? Date.parse(body.startTime) : NaN;
      // INFERENCE: a scheduled control without startTime starts at once.
      startMs = Number.isNaN(parsed) ? nowMs : parsed;
    }
    const durationSeconds =
      !isDefault && typeof body.duration === "number"
        ? body.duration
        : undefined;
    const incoming: Writable<StoredDerControl> = {
      controlId: request.controlId,
      controlType: type,
      isDefault,
      isSuperseded: false,
      priority,
      startMs,
      durationSeconds,
      field,
      payload: body,
    };
    // INFERENCE: a control with an already stored controlId replaces it.
    this.unmarkStarted(incoming.controlId);
    this.controls = this.controls.filter(
      (c) => c.controlId !== incoming.controlId,
    );

    const supersededIds: string[] = [];
    const rivals = this.controls.filter(
      (c) =>
        c.controlType === type && c.isDefault === isDefault && !c.isSuperseded,
    );
    // R04.FR.02 / R04.FR.05: no rival, plain accept. R04.FR.04: a default
    // never touches scheduled controls (rivals share isDefault).
    // R04.FR.03 / R04.FR.08: an existing control with a lower or equal
    // priority value keeps winning (equal, and the default case of FR.08,
    // are INFERENCE), so the new one is stored superseded.
    if (rivals.some((c) => c.priority <= priority)) {
      incoming.isSuperseded = true;
      supersededIds.push(incoming.controlId);
    } else {
      for (const c of rivals) {
        if (isDefault) {
          // R04.FR.03
          supersededIds.push(c.controlId);
        } else if (
          !DerControlStore.isStarted(c, nowMs) ||
          (incoming.startMs ?? nowMs) <= nowMs
        ) {
          // R04.FR.06 (not yet started), R04.FR.07 with an immediate start.
          supersededIds.push(c.controlId);
        }
        // R04.FR.07: a started control stays until the new one starts
        // (see advance()).
      }
      this.supersede(supersededIds);
    }
    this.controls = [...this.controls, incoming];
    return supersededIds.length > 0
      ? { status: "Accepted", supersededIds }
      : { status: "Accepted" };
  }

  private matches(
    c: StoredDerControl,
    filter: { isDefault?: boolean; controlType?: string; controlId?: string },
  ): boolean {
    if (filter.isDefault !== undefined && c.isDefault !== filter.isDefault) {
      return false;
    }
    if (filter.controlId !== undefined) return c.controlId === filter.controlId;
    if (filter.controlType !== undefined) {
      return c.controlType === filter.controlType;
    }
    return true;
  }

  get(
    filter: { isDefault?: boolean; controlType?: string; controlId?: string },
    nowMs: number,
  ): { status: DerStatus; controls: StoredDerControl[] } {
    this.dropExpired(nowMs);
    // R04.FR.36
    if (
      filter.controlId === undefined &&
      filter.controlType !== undefined &&
      !this.isSupported(filter.controlType)
    ) {
      return { status: "NotSupported", controls: [] };
    }
    const found = this.controls.filter((c) => this.matches(c, filter));
    // R04.FR.30: superseded controls are reported too (FR.33-37).
    return found.length === 0
      ? { status: "NotFound", controls: [] }
      : { status: "Accepted", controls: found };
  }

  clear(
    filter: { isDefault: boolean; controlType?: string; controlId?: string },
    nowMs: number,
  ): { status: DerStatus } {
    this.dropExpired(nowMs);
    // R04.FR.43
    if (
      filter.controlId === undefined &&
      filter.controlType !== undefined &&
      !this.isSupported(filter.controlType)
    ) {
      return { status: "NotSupported" };
    }
    const doomed = this.controls.filter((c) => this.matches(c, filter));
    // R04.FR.44: neither controlType nor controlId clears everything of that
    // isDefault and is Accepted even when nothing was stored.
    // R04.FR.41/FR.42: NotFound when a given type or id is not set.
    if (
      doomed.length === 0 &&
      (filter.controlId !== undefined || filter.controlType !== undefined)
    ) {
      return { status: "NotFound" };
    }
    // R04.FR.45 / R04.FR.46
    this.controls = this.controls.filter((c) => !doomed.includes(c));
    return { status: "Accepted" };
  }

  /**
   * The control of `type` executed at `nowMs` (R04.FR.09, FR.11): the started,
   * not superseded, not expired scheduled control with the lowest priority
   * value, else the not superseded default; null when none.
   */
  active(type: DerControlType, nowMs: number): StoredDerControl | null {
    const best = (list: StoredDerControl[]): StoredDerControl | null =>
      list.reduce<StoredDerControl | null>(
        (acc, c) => (acc === null || c.priority < acc.priority ? c : acc),
        null,
      );
    const mine = this.controls.filter(
      (c) => c.controlType === type && !c.isSuperseded,
    );
    return (
      best(mine.filter((c) => DerControlStore.isStarted(c, nowMs))) ??
      best(mine.filter((c) => c.isDefault))
    );
  }

  /**
   * Start/stop edges in (fromMs, toMs] of scheduled controls, in time order,
   * for NotifyDERStartStop (R04.FR.20-22). A start supersedes the started
   * controls of the same type with a higher priority value (R04.FR.07,
   * FR.21). Expired controls are deleted afterwards (R04.FR.10).
   */
  advance(fromMs: number, toMs: number): DerEdge[] {
    interface Pending {
      c: StoredDerControl;
      atMs: number;
      started: boolean;
    }
    const pending: Pending[] = [];
    for (const c of this.controls) {
      if (c.isDefault || c.startMs === undefined) continue;
      if (c.startMs > fromMs && c.startMs <= toMs) {
        pending.push({ c, atMs: c.startMs, started: true });
      }
      const end = DerControlStore.endMs(c);
      if (end > fromMs && end <= toMs) {
        pending.push({ c, atMs: end, started: false });
      }
    }
    // Time order; at the same instant the stop comes before the start.
    pending.sort(
      (a, b) => a.atMs - b.atMs || Number(a.started) - Number(b.started),
    );
    const edges: DerEdge[] = [];
    for (const p of pending) {
      if (p.started) {
        // R04.FR.20: superseded controls send no start.
        const self = p.c.controlId;
        if (this.controls.find((c) => c.controlId === self)?.isSuperseded) {
          continue;
        }
        const ids: string[] = [];
        for (const o of this.controls) {
          if (
            o.controlId !== self &&
            !o.isDefault &&
            o.controlType === p.c.controlType &&
            !o.isSuperseded &&
            o.priority > p.c.priority &&
            DerControlStore.isStarted(o, p.atMs)
          ) {
            ids.push(o.controlId);
          }
        }
        this.supersede(ids);
        this.markStarted(p.c.controlId);
        edges.push(
          ids.length > 0
            ? {
                controlId: p.c.controlId,
                started: true,
                atMs: p.atMs,
                supersededIds: ids,
              }
            : { controlId: p.c.controlId, started: true, atMs: p.atMs },
        );
      } else if (this.started.includes(p.c.controlId)) {
        // R04.FR.22
        this.unmarkStarted(p.c.controlId);
        edges.push({ controlId: p.c.controlId, started: false, atMs: p.atMs });
      }
    }
    this.dropExpired(toMs);
    return edges;
  }

  all(): readonly StoredDerControl[] {
    return this.controls;
  }
}
