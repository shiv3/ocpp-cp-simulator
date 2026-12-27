import type { ChargePoint } from "@ocpp-cp-simulator/core/cp/domain/charge-point/ChargePoint";
import type { Connector } from "@ocpp-cp-simulator/core/cp/domain/connector/Connector";
import type { ConnectorRuntimeSnapshot } from "@ocpp-cp-simulator/core/cp/domain/persistence/ConnectorRuntimeRepository";
import type { AutoTrafficRunner } from "@ocpp-cp-simulator/core/cp/application/services/AutoTrafficRunner";
import type { ChargePointInitOptions } from "../types";
import type { CLIEvent, SessionSettledInfo } from "./cliEvents";
import type { RegisterFollowers } from "./registerFollowers";
import type { OCPPStatus } from "@ocpp-cp-simulator/core/cp/domain/types/OcppTypes";

/**
 * What the event forwarders need from `CLIChargePointService`. Reassigned
 * fields (`unsubscribes`, `connectorUnsubscribes`, `init`) are getters /
 * setters so the forwarders always see the service's current value.
 */
export interface ForwarderHost {
  readonly chargePoint: ChargePoint;
  readonly unsubscribes: Array<() => void>;
  readonly connectorUnsubscribes: Array<() => void>;
  init: ChargePointInitOptions;
  readonly autoTraffic: Map<number, AutoTrafficRunner>;
  /** The events of the register and the SoC, for whoever follows them. */
  readonly registers: RegisterFollowers;
  emit(evt: CLIEvent): void;
  notifySessionSettled(info: SessionSettledInfo): void;
  persistConnectorRuntime(
    connector: ReturnType<ChargePoint["connectors"]["get"]>,
    connectorId: number,
  ): void;
  /** What the connector's stored row would hold now. */
  runtimeOf(
    connector: Connector,
    connectorId: number,
  ): ConnectorRuntimeSnapshot;
  handleConnectAutoStart(): void;
  handleStatusAutoStart(connectorId: number, status: OCPPStatus): void;
  handleStatusChangeAutoTrigger(
    connectorId: number,
    previousStatus: OCPPStatus,
    status: OCPPStatus,
  ): void;
  attachStateHistoryForwarder(): void;
}
