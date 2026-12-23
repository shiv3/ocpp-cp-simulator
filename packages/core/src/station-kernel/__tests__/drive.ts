import type { Json, ProtocolAdapter, WireCall } from "../adapter";
import {
  createStationDocument,
  type StationPolicy,
  type StationSpec,
} from "../document";
import { StationRunner, type Link, type StationSnapshot } from "../runner";

/**
 * Test rig: one station on a scripted CSMS and a counter clock (one second
 * per command or answer). The verbs are station-domain verbs; the same script
 * runs on any adapter.
 */

const BOOT_TIME = Date.UTC(2026, 0, 1);

/** The answers of a CSMS that accepts everything, for either version. */
export function acceptingCsms(at: () => number): Link {
  const answer = (call: WireCall): Json => {
    switch (call.action) {
      case "BootNotification":
        return {
          status: "Accepted",
          currentTime: new Date(at()).toISOString(),
          interval: 3600,
        };
      case "Authorize":
        return "idTag" in (call.payload as object)
          ? { idTagInfo: { status: "Accepted" } }
          : { idTokenInfo: { status: "Accepted" } };
      case "StartTransaction":
        return { transactionId: 1, idTagInfo: { status: "Accepted" } };
      case "StopTransaction":
        return { idTagInfo: { status: "Accepted" } };
      case "TransactionEvent":
        return { idTokenInfo: { status: "Accepted" } };
      case "Heartbeat":
        return { currentTime: new Date(at()).toISOString() };
      default:
        return {};
    }
  };
  return (_id, call) => ({ result: answer(call) });
}

export interface DriveOptions {
  readonly evses?: StationSpec["evses"];
  readonly policy?: Partial<StationPolicy>;
  /** Continue from a snapshot instead of a new station. */
  readonly from?: StationSnapshot;
  /** `false` while the link is down. */
  readonly online?: () => boolean;
}

export class Drive<S extends Json = Json> {
  private clock = BOOT_TIME;
  private sessions = 0;
  readonly runner: StationRunner<S>;

  constructor(adapter: ProtocolAdapter<S>, options: DriveOptions = {}) {
    const accept = acceptingCsms(() => this.tick());
    const link: Link = (id, call) =>
      options.online?.() === false ? undefined : accept(id, call);
    this.runner = new StationRunner(
      adapter,
      link,
      () => this.tick(),
      options.from ??
        createStationDocument({
          evses: options.evses ?? [1],
          policy: { ...adapter.defaultPolicy, ...options.policy },
        }),
    );
    if (options.from) {
      this.clock = BOOT_TIME + options.from.station.rev * 1000;
      this.sessions = Object.keys(options.from.station.sessions).length;
    }
  }

  private tick(): number {
    this.clock += 1000;
    return this.clock;
  }

  get now(): number {
    return this.clock;
  }

  boot(): this {
    this.runner.dispatch({ type: "Connect", at: this.tick() });
    return this;
  }

  /** Somebody arrives at the connector, no cable (the legacy rig's `plugIn`,
   *  which wrote the 1.6 status `Preparing`). */
  occupy(evseId = 1, connectorId = 1): this {
    this.runner.dispatch({
      type: "Occupy",
      at: this.tick(),
      evseId,
      connectorId,
    });
    return this;
  }

  /** The legacy rig's `unplug`: leave the EVSE, and report it either way. */
  leave(evseId = 1, connectorId = 1): this {
    const evse = this.runner.document.evses[evseId];
    this.runner.dispatch(
      evse.activeConnectorId === null
        ? { type: "ReportStatus", at: this.tick(), evseId, connectorId }
        : { type: "Vacate", at: this.tick(), evseId },
    );
    return this;
  }

  plugIn(evseId = 1, connectorId = 1): this {
    this.runner.dispatch({
      type: "PlugIn",
      at: this.tick(),
      evseId,
      connectorId,
    });
    return this;
  }

  unplug(evseId = 1): this {
    this.runner.dispatch({ type: "Unplug", at: this.tick(), evseId });
    return this;
  }

  evReady(ready: boolean, evseId = 1): this {
    this.runner.dispatch({
      type: "SetEvReady",
      at: this.tick(),
      evseId,
      ready,
    });
    return this;
  }

  authorize(tag: string): this {
    this.runner.dispatch({
      type: "Authorize",
      at: this.tick(),
      token: { value: tag, kind: "ISO14443" },
    });
    return this;
  }

  start(tag = "TAG-1", evseId = 1, connectorId = 1): this {
    this.sessions += 1;
    this.runner.dispatch({
      type: "RequestStart",
      at: this.tick(),
      evseId,
      connectorId,
      token: { value: tag, kind: "ISO14443" },
      sessionId: `00000000-0000-4000-8000-${String(this.sessions).padStart(12, "0")}`,
    });
    return this;
  }

  meter(energyWh: number, evseId = 1): this {
    this.runner.dispatch({
      type: "SetEnergyRegister",
      at: this.tick(),
      evseId,
      energyWh,
    });
    return this;
  }

  sample(evseId = 1): this {
    this.runner.dispatch({ type: "SampleMeter", at: this.tick(), evseId });
    return this;
  }

  stop(evseId = 1): this {
    this.runner.dispatch({
      type: "StopSession",
      at: this.tick(),
      evseId,
      reason: "Local",
    });
    return this;
  }

  advanceTo(at: number): this {
    this.clock = at;
    this.runner.dispatch({ type: "Tick", at });
    return this;
  }

  /** `Action payload-summary` of every CALL the station sent. */
  calls(): string[] {
    return this.runner.frames
      .filter((f) => f.dir === "CP>")
      .map((f) => `${f.action} ${summary(f.action ?? "", f.payload)}`);
  }
}

function summary(action: string, payload: Json): string {
  const p = payload as { readonly [key: string]: Json };
  const info = (p.transactionInfo ?? {}) as { readonly [key: string]: Json };
  switch (action) {
    case "StatusNotification":
      return p.status !== undefined
        ? `${String(p.connectorId)} ${String(p.status)}`
        : `${String(p.evseId)}/${String(p.connectorId)} ${String(p.connectorStatus)}`;
    case "TransactionEvent":
      return [
        p.eventType,
        p.triggerReason,
        info.chargingState ?? info.stoppedReason,
      ]
        .map(String)
        .join(" ");
    default:
      return "";
  }
}
