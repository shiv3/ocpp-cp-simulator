import { LogType, type Logger } from "../../shared/Logger";
import type { Connector } from "../connector/Connector";
import type { ConnectorWrite } from "../connector/ConnectorRecord";
import type { ChargePoint } from "../charge-point/ChargePoint";
import type { MonitorEvaluation } from "../monitoring/MonitorEvaluation";
import type { VariableMonitor } from "../monitoring/VariableMonitor";
import type { StationTopology } from "../topology/StationTopology";
import type { Outbox } from "../transport/Outbox";
import {
  OCPPStatus,
  type ChargePointErrorCode,
  type ChargePointStatus,
} from "../types/OcppTypes";
import { isOcpp2Version } from "../types/OcppVersion";
import {
  FaultError,
  type ActiveFault,
  type FaultClearRequest,
  type FaultRaiseRequest,
  type FaultRaiseResult,
} from "./FaultTypes";
import { mrecById } from "./mrec";
import type { StationState } from "../services/StationState";
import {
  activeFaults,
  addFault,
  nextEventSeq,
  nextFaultSeq,
  removeFault,
} from "../../../station-kernel/faults";

/** What the fault controller needs from its charge point. */
export interface FaultHost {
  readonly chargePoint: Pick<
    ChargePoint,
    | "getConnector"
    | "isSoapChargePoint"
    | "sendStatusNotificationRaw"
    | "statusWhenFree"
    | "stopTransaction"
    | "updateConnectorStatus"
  >;
  readonly connectors: () => Map<number, Connector>;
  readonly logger: () => Logger;
  readonly monitorEvaluation: () => MonitorEvaluation | undefined;
  readonly nowDate: () => Date;
  readonly ocppVersion: () => string;
  readonly outbox: () => Outbox;
  readonly stationState: () => StationState;
  readonly status: () => ChargePointStatus;
  readonly topology: () => StationTopology;
  readonly writeConnector: (connectorId: number, write: ConnectorWrite) => void;
  /** A station without power raises and clears nothing (#455). */
  readonly assertPowered: () => void;
}

interface Effective {
  readonly errorCode: ChargePointErrorCode;
  readonly vendorErrorCode: string | null;
  readonly info: string | null;
}

const NO_FAULT: Effective = {
  errorCode: "NoError",
  vendorErrorCode: null,
  info: null,
};

/**
 * Stateful hardware faults (#1154), per station and connector.
 *
 * A fault is raised and cleared by name; several may be active at once. A
 * connector is Faulted while any `fault`-severity fault is active on it and
 * goes back to the status it would show when free once the last one clears
 * (a stopped transaction does not resume). The error a StatusNotification
 * carries is the most recently raised active fault of the connector.
 *
 * OCPP 1.6 reports through StatusNotification errorCode / vendorErrorCode /
 * info (§4.9, §7.6). OCPP 2.x reports the connector status through
 * StatusNotification and the error through a NotifyEvent (N07,
 * HardWiredNotification, variable `Problem`, `techCode`). Nothing runs
 * until a fault is raised.
 */
export class FaultController {
  constructor(private readonly host: FaultHost) {}

  /** The active faults, oldest first: the `faults` slice of the station
   *  state, not stored. */
  list(): ActiveFault[] {
    return activeFaults(
      this.host.stationState().get("faults"),
    ) as ActiveFault[];
  }

  /** Whether an active fault keeps the connector Faulted. */
  blocks(connectorId: number): boolean {
    return this.stateOf(connectorId).blocking;
  }

  /** What connector 0 reports when the station's own status is `status`:
   *  Faulted with its error while a station fault is active (1.6 §4.9). */
  stationReport(status: ChargePointStatus): {
    status: ChargePointStatus;
    details?: ReturnType<typeof statusOptions>;
  } {
    const { blocking, effective } = this.stateOf(0);
    if (effective === NO_FAULT) return { status };
    return {
      status: blocking ? OCPPStatus.Faulted : status,
      details: statusOptions(effective),
    };
  }

  /** The error of the connector's active faults, again: a connection loss
   *  clears the one its record holds. */
  restoreError(connectorId: number): void {
    const { effective } = this.stateOf(connectorId);
    if (effective !== NO_FAULT) this.writeError(connectorId, effective);
  }

  raise(request: FaultRaiseRequest): FaultRaiseResult {
    if (this.host.chargePoint.isSoapChargePoint()) {
      throw new FaultError("unsupported_transport");
    }
    this.host.assertPowered();
    const connectorId = request.connectorId ?? 0;
    const connector =
      connectorId === 0
        ? undefined
        : this.host.chargePoint.getConnector(connectorId);
    if (connectorId !== 0 && !connector) {
      throw new FaultError(
        "unknown_connector",
        `Connector ${connectorId} not found`,
      );
    }
    const code = this.resolveCode(request);
    const severity = request.severity ?? "fault";
    const faultId = request.faultId ?? this.nextFaultId(connectorId);
    const duplicate = this.list().find((f) => f.faultId === faultId);
    if (duplicate) {
      throw new FaultError("duplicate_fault_id", `Fault ${faultId} is active`);
    }
    const same = this.list().find(
      (f) =>
        f.connectorId === connectorId &&
        f.severity === severity &&
        f.errorCode === code.errorCode &&
        f.vendorErrorCode === code.vendorErrorCode &&
        f.mrec === code.mrec,
    );
    if (same) {
      return { fault: same, alreadyActive: true, transactionStopped: false };
    }
    const fault: ActiveFault = {
      faultId,
      connectorId,
      severity,
      errorCode: code.errorCode,
      ...(code.vendorErrorCode !== undefined && {
        vendorErrorCode: code.vendorErrorCode,
      }),
      ...(code.mrec !== undefined && { mrec: code.mrec }),
      ...(request.info !== undefined && { info: request.info }),
      interruptCharging: request.interruptCharging ?? severity === "fault",
      raisedAt: this.host.nowDate().toISOString(),
    };
    const before = this.stateOf(connectorId);
    this.host
      .stationState()
      .put("faults", addFault(this.host.stationState().get("faults"), fault));
    this.host
      .logger()
      .warn(
        `Fault ${faultId} raised on ${scopeName(connectorId)}: ${fault.errorCode}${fault.vendorErrorCode ? ` (${fault.vendorErrorCode})` : ""}, ${severity}`,
        LogType.SYSTEM,
      );
    let transactionStopped = false;
    if (
      connector &&
      severity === "fault" &&
      fault.interruptCharging &&
      connector.hasRunningTransaction
    ) {
      // Ends the transaction first, so the CSMS sees StopTransaction
      // (Finishing) and then Faulted.
      this.host.chargePoint.stopTransaction(
        connector,
        fault.mrec === 8 ? "EmergencyStop" : "Other",
      );
      transactionStopped = true;
    }
    this.publish(connectorId, before);
    this.notifyEvent(fault, false);
    return { fault, alreadyActive: false, transactionStopped };
  }

  /** Clears the faults the request selects; returns them. */
  clear(request: FaultClearRequest): ActiveFault[] {
    this.host.assertPowered();
    let selected: ActiveFault[];
    if (request.faultId !== undefined) {
      const fault = this.list().find((f) => f.faultId === request.faultId);
      if (!fault) {
        throw new FaultError(
          "fault_not_found",
          `Fault ${request.faultId} is not active`,
        );
      }
      selected = [fault];
    } else if (request.all === true) {
      selected = this.list();
    } else if (
      request.connectorId !== undefined ||
      request.mrec !== undefined
    ) {
      selected = this.list().filter(
        (f) =>
          (request.connectorId === undefined ||
            f.connectorId === request.connectorId) &&
          (request.mrec === undefined || f.mrec === request.mrec),
      );
    } else {
      throw new FaultError(
        "no_selector",
        "Name a faultId, a connectorId / mrec, or all",
      );
    }
    const touched = new Set(selected.map((f) => f.connectorId));
    const before = new Map(
      [...touched].map((id) => [id, this.stateOf(id)] as const),
    );
    for (const fault of selected) {
      const state = this.host.stationState();
      state.put("faults", removeFault(state.get("faults"), fault.faultId));
    }
    for (const id of touched) this.publish(id, before.get(id)!);
    for (const fault of selected) this.notifyEvent(fault, true);
    for (const fault of selected) {
      this.host
        .logger()
        .info(
          `Fault ${fault.faultId} cleared on ${scopeName(fault.connectorId)}`,
          LogType.SYSTEM,
        );
    }
    return selected;
  }

  private resolveCode(request: FaultRaiseRequest): {
    errorCode: ChargePointErrorCode;
    vendorErrorCode?: string;
    mrec?: number;
  } {
    if (request.mrec !== undefined) {
      const entry = mrecById(request.mrec);
      if (!entry) {
        throw new FaultError(
          "unknown_mrec",
          `MREC ${request.mrec} is not in the built-in table`,
        );
      }
      return {
        errorCode: entry.errorCode,
        vendorErrorCode: entry.techCode,
        mrec: entry.id,
      };
    }
    if (request.errorCode === undefined || request.errorCode === "NoError") {
      throw new FaultError(
        "no_fault_code",
        "Give an mrec or an errorCode other than NoError",
      );
    }
    return {
      errorCode: request.errorCode,
      ...(request.vendorErrorCode !== undefined && {
        vendorErrorCode: request.vendorErrorCode,
      }),
    };
  }

  /** What the connector (or station) reports now from its active faults. */
  private stateOf(connectorId: number): {
    blocking: boolean;
    effective: Effective;
  } {
    const faults = this.list().filter((f) => f.connectorId === connectorId);
    const blocking = faults.filter((f) => f.severity === "fault");
    // The latest raised blocking fault, else the latest warning.
    const latest = blocking.at(-1) ?? faults.at(-1);
    return {
      blocking: blocking.length > 0,
      effective: latest
        ? {
            errorCode: latest.errorCode,
            vendorErrorCode: latest.vendorErrorCode ?? null,
            info: latest.info ?? null,
          }
        : NO_FAULT,
    };
  }

  private writeError(connectorId: number, error: Effective): void {
    this.host.writeConnector(connectorId, {
      kind: "errorCode",
      errorCode: error.errorCode,
    });
    this.host.writeConnector(connectorId, {
      kind: "errorInfo",
      errorInfo: error.info,
    });
    this.host.writeConnector(connectorId, {
      kind: "vendorErrorCode",
      vendorErrorCode: error.vendorErrorCode,
    });
  }

  /** Announces the change of one scope from `before` to now. */
  private publish(
    connectorId: number,
    before: { blocking: boolean; effective: Effective },
  ): void {
    const now = this.stateOf(connectorId);
    const { effective } = now;
    const cp = this.host.chargePoint;
    const unchanged =
      before.blocking === now.blocking &&
      sameEffective(before.effective, effective);
    if (unchanged) return;
    const opts = statusOptions(effective);
    if (connectorId === 0) {
      // The station scope: reported on connector 0 only (1.6); 2.x has no
      // station StatusNotification and reports it by NotifyEvent. No
      // cascade onto the connectors.
      cp.sendStatusNotificationRaw(
        0,
        now.blocking ? OCPPStatus.Faulted : this.host.status(),
        opts,
      );
      return;
    }
    const connector = cp.getConnector(connectorId);
    if (!connector) return;
    this.writeError(connectorId, effective);
    // 2.x StatusNotification carries no error: only a status change is sent.
    const v2 = isOcpp2Version(this.host.ocppVersion());
    if (now.blocking) {
      if (connector.status === OCPPStatus.Faulted) {
        // Another blocking fault: re-announce the error under the same status.
        if (!v2) {
          cp.sendStatusNotificationRaw(connectorId, OCPPStatus.Faulted, opts);
        }
      } else {
        cp.updateConnectorStatus(connectorId, OCPPStatus.Faulted);
      }
    } else if (before.blocking) {
      // The last blocking fault is gone; a remaining warning rides on the
      // status the connector shows when free.
      cp.updateConnectorStatus(connectorId, cp.statusWhenFree(connectorId));
    } else if (!v2) {
      cp.sendStatusNotificationRaw(connectorId, connector.status, opts);
    }
  }

  /** 2.x: the NotifyEvent of a raised or cleared fault (N07, hardwired). */
  private notifyEvent(fault: ActiveFault, cleared: boolean): void {
    if (!isOcpp2Version(this.host.ocppVersion())) return;
    const evaluation = this.host.monitorEvaluation();
    const techCode = fault.vendorErrorCode ?? fault.errorCode;
    this.host.outbox().publish({
      kind: "notifyEvent",
      events: [
        {
          eventId: evaluation
            ? evaluation.allocateEventId()
            : this.ownEventId(),
          timestamp: this.host.nowDate(),
          monitor: this.componentOf(fault.connectorId),
          trigger: "Alerting",
          cleared,
          actualValue: cleared ? "false" : "true",
          hardwired: {
            techCode,
            ...(fault.info !== undefined && { techInfo: fault.info }),
          },
        },
      ],
    });
  }

  private nextFaultId(connectorId: number): string {
    const state = this.host.stationState();
    const { seq, next } = nextFaultSeq(state.get("faults"));
    state.put("faults", next);
    return `fault-${connectorId}-${seq}`;
  }

  private ownEventId(): number {
    const state = this.host.stationState();
    const { id, next } = nextEventSeq(state.get("faults"));
    state.put("faults", next);
    return id;
  }

  /** The component the fault belongs to, as the `monitor` of its event: only
   *  `component` and `variable` are read for a hardwired event. */
  private componentOf(connectorId: number): VariableMonitor {
    const address = this.host.topology().addressOf(connectorId);
    const component: VariableMonitor["component"] =
      address.scope === "connector"
        ? {
            name: "Connector",
            evse: { id: address.evseId, connectorId: address.connectorId },
          }
        : { name: "ChargingStation" };
    return {
      id: 0,
      type: "UpperThreshold",
      severity: 0,
      value: 0,
      transaction: false,
      component,
      variable: { name: "Problem" },
      valueKey: "",
      origin: "HardWiredMonitor",
    };
  }
}

function statusOptions(effective: Effective) {
  return {
    errorCode: effective.errorCode,
    ...(effective.info !== null && { info: effective.info }),
    ...(effective.vendorErrorCode !== null && {
      vendorErrorCode: effective.vendorErrorCode,
    }),
  };
}

function sameEffective(a: Effective, b: Effective): boolean {
  return (
    a.errorCode === b.errorCode &&
    a.vendorErrorCode === b.vendorErrorCode &&
    a.info === b.info
  );
}

function scopeName(connectorId: number): string {
  return connectorId === 0 ? "the station" : `connector ${connectorId}`;
}
