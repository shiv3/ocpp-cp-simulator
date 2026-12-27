import type { StationSummary } from "@ocpp-cp-simulator/contracts/index";
import { realClock } from "@ocpp-cp-simulator/core/cp/shared/clock";
import type { CLIChargePointService } from "../service";
import type { CPRegistry } from "./CPRegistry";

/** How long changes are collected before they are sent. */
const SEND_EVERY_MS = 250;
/** How often the registers of the running transactions are looked at. */
const READ_REGISTERS_EVERY_MS = 2_000;

type ConnectorSummary = StationSummary["connectors"][number];
const LIVE_STATES = ["running", "paused", "stepping", "waiting"] as const;

export interface StationSummariesHost {
  /** Whether anybody listens. */
  heard(): boolean;
  send(changed: StationSummary[]): void;
}

/**
 * The scope `"summaries"`: what a list of stations shows, in one message for
 * all that changed. A station is looked at again after any event of its own
 * and, for the meter readings, every few seconds while it has a transaction;
 * it is sent when its summary differs from the one sent last. The interval is
 * wall time: it is for somebody who watches, at any speed of the stations'
 * clock.
 */
export class StationSummaries {
  private readonly touched = new Set<string>();
  /** The summary sent last, as JSON. */
  private readonly sent = new Map<string, string>();
  /** Stations with a transaction when they were last looked at. */
  private readonly charging = new Set<string>();
  private timer: ReturnType<typeof realClock.setTimeout> | null = null;
  private registersReadAt = 0;

  constructor(
    private readonly registry: Pick<CPRegistry, "get" | "list">,
    private readonly host: StationSummariesHost,
  ) {}

  /** Something happened at a station. */
  touch(cpId: string): void {
    if (!this.host.heard()) return;
    this.touched.add(cpId);
    this.schedule();
  }

  /** A register or SoC of the station moved. The ones of a station with a
   *  transaction are looked at every few seconds anyway. */
  moved(cpId: string): void {
    if (!this.charging.has(cpId)) this.touch(cpId);
  }

  /** Every station now, for somebody who begins to listen. */
  snapshot(): StationSummary[] {
    // What was sent before says nothing to them: a station that goes back to
    // it has to be sent again.
    this.sent.clear();
    const all = [...this.registry.list()].flatMap((cpId) => {
      const summary = this.read(cpId);
      return summary ? [summary] : [];
    });
    this.schedule();
    return all;
  }

  close(): void {
    if (this.timer !== null) realClock.clearTimeout(this.timer);
    this.timer = null;
  }

  private schedule(): void {
    this.timer ??= realClock.setTimeout(() => this.flush(), SEND_EVERY_MS);
  }

  private flush(): void {
    this.timer = null;
    if (!this.host.heard()) {
      this.touched.clear();
      this.charging.clear();
      this.sent.clear();
      return;
    }
    const now = realClock.now();
    if (now - this.registersReadAt >= READ_REGISTERS_EVERY_MS) {
      this.registersReadAt = now;
      for (const cpId of this.charging) this.touched.add(cpId);
    }
    const changed: StationSummary[] = [];
    for (const cpId of this.touched) {
      const summary = this.read(cpId);
      if (!summary) continue;
      const json = JSON.stringify(summary);
      if (this.sent.get(cpId) === json) continue;
      this.sent.set(cpId, json);
      changed.push(summary);
    }
    this.touched.clear();
    if (changed.length > 0) this.host.send(changed);
    if (this.charging.size > 0) this.schedule();
  }

  private read(cpId: string): StationSummary | null {
    const service = this.registry.get(cpId);
    const summary = service ? summaryOf(cpId, service) : null;
    if (summary?.connectors.some((c) => c.transactionId !== null)) {
      this.charging.add(cpId);
    } else {
      this.charging.delete(cpId);
    }
    if (!summary) this.sent.delete(cpId);
    return summary;
  }
}

function summaryOf(
  cpId: string,
  service: CLIChargePointService,
): StationSummary {
  const { chargePoint } = service;
  const { intervalSeconds, lastSentAt } = chargePoint.heartbeat;
  return {
    cpId,
    status: chargePoint.status,
    // A SOAP station has no connection; its status tells.
    connected: !chargePoint.isSoapChargePoint() && chargePoint.isOnline(),
    error: chargePoint.error,
    heartbeat: {
      intervalSeconds,
      lastSentAt: lastSentAt ? lastSentAt.toISOString() : null,
    },
    connectors: [...chargePoint.connectors.values()].map((connector) => {
      const run = activeRunOf(service, connector.id);
      return {
        id: connector.id,
        status: connector.status,
        meterValue: connector.meterValue,
        soc: connector.soc,
        transactionId: connector.transaction?.id ?? null,
        ...(run ? { run } : {}),
      };
    }),
  };
}

/** The run in flight on a connector: one that waits for something, if any. */
function activeRunOf(
  service: CLIChargePointService,
  connectorId: number,
): ConnectorSummary["run"] {
  let first: ConnectorSummary["run"];
  for (const scenario of service.listScenarios(connectorId)) {
    const { active, name, scenarioId } = scenario;
    const state = LIVE_STATES.find((s) => s === scenario.state);
    if (!active || !state) continue;
    const expectation =
      state === "waiting"
        ? service.getScenarioStatus(connectorId, scenarioId)?.expectation
        : null;
    if (expectation) {
      const waitingFor =
        expectation.action ?? expectation.targetStatus ?? expectation.type;
      return { state, name, waitingFor };
    }
    first ??= { state, name };
  }
  return first;
}
