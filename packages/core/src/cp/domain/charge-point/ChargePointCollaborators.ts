import { WireRuleHandle } from "./wireRuleHandle";
export { WireRuleHandle };
import type { StationTimers } from "../services/StationTimers";
import type { Logger } from "../../shared/Logger";
import type { EventEmitter } from "../../shared/EventEmitter";
import type { SimClock } from "../../shared/clock";
import type { StationAuthorization } from "../auth/StationAuthorization";
import type { LocalAuthListManager } from "../auth/LocalAuthList";
import type { Connector } from "../connector/Connector";
import type { ConnectorWrite } from "../connector/ConnectorRecord";
import type { ChargePointEngine } from "../engine/ChargePointEngine";
import type { MonitoringStore } from "../monitoring/MonitoringStore";
import type { MonitorEvaluation } from "../monitoring/MonitorEvaluation";
import type { LogSink } from "../persistence/LogSink";
import type { StationStore } from "../persistence/StationStore";
import type { ReservationManager } from "../reservation/Reservation";
import type { CertificateStore } from "../security/CertificateStore";
import type { NetworkProfileStore } from "../security/networkProfiles";
import type { ChargePointHeartbeat } from "../services/ChargePointHeartbeat";
import type { ChargePointStateManager } from "../services/ChargePointStateManager";
import type { ChargePointTimelineProjector } from "../services/ChargePointTimeline";
import type { StationTopology } from "../topology/StationTopology";
import type { ChargePointSocket } from "../transport/ChargePointSocket";
import type { OcppCallActions } from "../transport/OcppCallActions";
import type { Outbox } from "../transport/Outbox";
import type { RawFrameSink } from "../transport/RawFrameSink";
import type { ChargePointStatus } from "../types/OcppTypes";
import type { ReconnectPolicy } from "../../shared/ReconnectPolicy";
import { AuthorizationFlow } from "./AuthorizationFlow";
import type { StationState } from "../services/StationState";
import { BootLifecycle, BootStateStore } from "./BootLifecycle";
import { CallOverrides } from "./CallOverrides";
import type { CellularLinkController } from "./CellularLinkController";
import type { ChargePoint } from "./ChargePoint";
import { ChargingProfileControl } from "./ChargingProfileControl";
import type { ChargingProfileStore } from "./ChargingProfileStore";
import { ClientCertificateSwitch } from "./ClientCertificateSwitch";
import type { ClockAlignedMeterScheduler } from "./ClockAlignedMeterScheduler";
import { ConfigurationWiring } from "./ConfigurationWiring";
import type { ConfigurationStore } from "./ConfigurationStore";
import { DisplayMessagesPart } from "./DisplayMessagesPart";
import { IdentityRename } from "./IdentityRename";
import { CsmsUrlChange } from "./CsmsUrlChange";
import { ConnectionTimeouts } from "./ConnectionTimeouts";
import { ConnectorStatusControl } from "./ConnectorStatusControl";
import { ConnectorWiring } from "./ConnectorWiring";
import type { DeviceModelTargets } from "./DeviceModelTargets";
import { DeviceModelPublisher } from "./DeviceModelPublisher";
import type { MainMeter } from "./MainMeter";
import { MeterSampling } from "./MeterSampling";
import { OutageLifecycle } from "./OutageLifecycle";
import { PlugInFlow } from "./PlugInFlow";
import { PowerLossController } from "./PowerLossController";
import { FaultController } from "../faults/FaultController";
import { ResetOnIdle } from "./ResetOnIdle";
import { ScenarioCallOwnership } from "./ScenarioCallOwnership";
import { StationMessaging } from "./StationMessaging";
import { StationNotifications } from "./StationNotifications";
import type { VehicleBehaviorDriver } from "./VehicleBehaviorDriver";
import { StationContinuation } from "./StationContinuation";
import { TariffCostDisplay } from "./TariffCostDisplay";
import type { ChargePointEvents } from "./ChargePointEvents";

/**
 * What the charge point hands the collaborators: its private state, each
 * member read through a function because the fields behind them are assigned
 * after the collaborators are built or are reassigned later. The collaborator
 * hosts take the members they need from it.
 */
export interface StationContext {
  readonly authorization: () => StationAuthorization;
  readonly callCatalog: () => OcppCallActions | null;
  readonly cellular: () => CellularLinkController;
  readonly certificateStore: () => CertificateStore;
  readonly clock: () => SimClock;
  readonly clockAligned: () => ClockAlignedMeterScheduler;
  readonly configuration: () => ConfigurationStore;
  readonly connectors: () => Map<number, Connector>;
  readonly deviceModelTargets: () => DeviceModelTargets;
  readonly engine: () => ChargePointEngine;
  readonly events: () => EventEmitter<ChargePointEvents>;
  readonly heartbeat: () => ChargePointHeartbeat;
  readonly stationState: () => StationState;
  readonly localAuthListManager: () => LocalAuthListManager;
  readonly logSink: () => LogSink;
  readonly logger: () => Logger;
  readonly mainMeter: () => MainMeter | undefined;
  readonly monitoring: () => MonitoringStore;
  readonly monitorEvaluation: () => MonitorEvaluation | undefined;
  readonly networkProfiles: () => NetworkProfileStore;
  readonly nowDate: () => Date;
  readonly ocppVersion: () => string;
  readonly outbox: () => Outbox;
  readonly rawFrames: () => RawFrameSink | null;
  readonly reconnectPolicy: () => ReconnectPolicy;
  readonly store: () => StationStore;
  readonly reservationManager: () => ReservationManager;
  readonly timers: () => StationTimers;
  readonly stateManager: () => ChargePointStateManager;
  readonly stationProfiles: () => ChargingProfileStore;
  readonly status: () => ChargePointStatus;
  readonly setStatus: (status: ChargePointStatus) => void;
  readonly timelineProjector: () => ChargePointTimelineProjector;
  readonly topology: () => StationTopology;
  readonly txEndedAligned: () => ClockAlignedMeterScheduler;
  readonly vehicleDrivers: () => Map<number, VehicleBehaviorDriver>;
  readonly webSocket: () => ChargePointSocket | null;
  readonly assertPowered: () => void;
  readonly warnCapabilityProfileConflicts: () => void;
  readonly writeConnector: (connectorId: number, write: ConnectorWrite) => void;
}

/** The collaborators a charge point delegates to. */
export interface ChargePointCollaborators {
  readonly authorizationFlow: AuthorizationFlow;
  readonly boot: BootLifecycle;
  readonly bootState: BootStateStore;
  readonly callOverrides: CallOverrides;
  readonly certSwitch: ClientCertificateSwitch;
  readonly configWiring: ConfigurationWiring;
  readonly connectionTimeouts: ConnectionTimeouts;
  readonly connectorWiring: ConnectorWiring;
  readonly continuation: StationContinuation;
  readonly deviceModel: DeviceModelPublisher;
  readonly displayMessages: DisplayMessagesPart;
  readonly faults: FaultController;
  readonly identityRename: IdentityRename;
  readonly csmsUrlChange: CsmsUrlChange;
  readonly messaging: StationMessaging;
  readonly wireRules: WireRuleHandle;
  readonly notifications: StationNotifications;
  readonly outage: OutageLifecycle;
  readonly plugIn: PlugInFlow;
  readonly power: PowerLossController;
  readonly profileControl: ChargingProfileControl;
  readonly resetOnIdle: ResetOnIdle;
  readonly sampling: MeterSampling;
  readonly scenarioCalls: ScenarioCallOwnership;
  readonly statusControl: ConnectorStatusControl;
  readonly tariffCost: TariffCostDisplay;
}

/**
 * `ctx` extended with the collaborator's own members. Prototype-linked rather
 * than spread: the ~45 closures of `ctx` are not copied into each of the ~15
 * collaborators (each own property costs memory in a many-station process).
 */
function inheritCtx<C extends object, E extends object>(
  ctx: C,
  extra: E,
): C & E {
  return Object.assign(Object.create(ctx), extra);
}

/**
 * Build the collaborators of `cp`. Every host closure reads its target
 * lazily, through `ctx` or through the collaborators built here, so the
 * order of the entries below does not matter; none of the constructors
 * reads a host member.
 */
export function createCollaborators(
  cp: ChargePoint,
  ctx: StationContext,
): ChargePointCollaborators {
  const bootState = new BootStateStore(ctx.stationState());
  const c: ChargePointCollaborators = {
    authorizationFlow: new AuthorizationFlow(
      inheritCtx(ctx, { chargePoint: cp }),
    ),
    bootState,
    boot: new BootLifecycle(
      inheritCtx(ctx, {
        chargePoint: cp,
        state: bootState,
        outage: () => c.outage,
        statusControl: () => c.statusControl,
        clearOutage: () => c.outage.clearOutage(),
        power: () => c.power,
      }),
    ),
    callOverrides: new CallOverrides(),
    certSwitch: new ClientCertificateSwitch(
      inheritCtx(ctx, {
        reset: () => cp.reset(),
      }),
    ),
    configWiring: new ConfigurationWiring(
      inheritCtx(ctx, {
        chargePoint: () => cp,
        requireBootOnNextOpen: () => {
          c.outage.bootOnNextOpen = true;
        },
        rearmPeriodicSampling: () => c.sampling.rearmPeriodicSampling(),
        rearmTxEndedSampling: () => c.sampling.rearmTxEndedSampling(),
      }),
    ),
    connectionTimeouts: new ConnectionTimeouts(
      inheritCtx(ctx, { chargePoint: cp }),
    ),
    connectorWiring: new ConnectorWiring(
      inheritCtx(ctx, {
        chargePoint: cp,
        authorizationFlow: () => c.authorizationFlow,
        sampling: () => c.sampling,
      }),
    ),
    deviceModel: new DeviceModelPublisher(ctx),
    displayMessages: new DisplayMessagesPart(ctx),
    faults: new FaultController(inheritCtx(ctx, { chargePoint: cp })),
    identityRename: new IdentityRename(
      inheritCtx(ctx, { id: () => cp.ocppIdentity }),
    ),
    csmsUrlChange: new CsmsUrlChange(ctx),
    messaging: new StationMessaging(inheritCtx(ctx, { chargePoint: cp })),
    wireRules: cp.wireRules,
    notifications: new StationNotifications(ctx),
    continuation: new StationContinuation(
      inheritCtx(ctx, {
        acceptsHeartbeat: (seconds: number) => cp.startHeartbeat(seconds),
        boot: () => c.boot,
        outage: () => c.outage,
        power: () => c.power,
        state: bootState,
        statusControl: () => c.statusControl,
        tariffCost: () => c.tariffCost,
      }),
    ),
    outage: new OutageLifecycle(
      inheritCtx(ctx, {
        chargePoint: cp,
        state: bootState,
        boot: () => c.boot,
        armNetworkFailover: () => c.configWiring.armNetworkFailover(),
        callOverrides: () => c.callOverrides,
        certSwitch: () => c.certSwitch,
        connectionTimeouts: () => c.connectionTimeouts,
        power: () => c.power,
        sampling: () => c.sampling,
        scenarioCalls: () => c.scenarioCalls,
        statusControl: () => c.statusControl,
      }),
    ),
    plugIn: new PlugInFlow(
      inheritCtx(ctx, {
        chargePoint: cp,
        connectionTimeouts: () => c.connectionTimeouts,
      }),
    ),
    power: new PowerLossController(
      inheritCtx(ctx, {
        chargePoint: cp,
        markStartupEventPending: () => {
          c.boot.startupEventPending = true;
        },
        teardownAfterClose: () => c.outage.teardownAfterClose("station"),
      }),
    ),
    profileControl: new ChargingProfileControl(
      inheritCtx(ctx, { chargePoint: cp }),
    ),
    resetOnIdle: new ResetOnIdle(
      inheritCtx(ctx, {
        chargePoint: cp,
        identityRename: () => c.identityRename,
        csmsUrlChange: () => c.csmsUrlChange,
        restartOnNextOpen: () => {
          c.authorizationFlow.forgetAuthorizedParents();
          c.outage.prepareRestart("RemoteReset");
        },
        markStartupEventPending: () => {
          c.boot.startupEventPending = true;
        },
      }),
    ),
    sampling: new MeterSampling(inheritCtx(ctx, { chargePoint: cp })),
    scenarioCalls: new ScenarioCallOwnership(ctx),
    statusControl: new ConnectorStatusControl(
      inheritCtx(ctx, {
        chargePoint: cp,
        connectionTimeouts: () => c.connectionTimeouts,
      }),
    ),
    tariffCost: new TariffCostDisplay(
      inheritCtx(ctx, { isOnline: () => cp.isOnline() }),
    ),
  };
  return c;
}
