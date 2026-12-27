import type { StoredPendingMessage } from "../persistence/PendingMessageRepository";
import {
  FEATURE_CTRLR_KEYS,
  publishFeatureAvailability,
} from "../device-model/variablesFeatureCtrlrs";
import type { EventEmitter } from "../../shared/EventEmitter";
import { LogType, type Logger } from "../../shared/Logger";
import type { ReconnectPolicy } from "../../shared/ReconnectPolicy";
import type { WsClientOptions } from "../../shared/WsClientOptions";
import {
  RngStreams,
  systemRngStreams,
  type Rng,
  type RngSource,
} from "../../shared/rng";
import type { SimClock } from "../../shared/clock";
import type { LogSink } from "../persistence/LogSink";
import type { ChargePointSocket } from "../transport/ChargePointSocket";
import type { ChargePointEvents } from "./ChargePointEvents";
import { AuthorizationCache } from "../auth/AuthorizationCache";
import { idTokenMaxLength } from "../auth/AuthorizationCacheSeed";
import { LocalAuthListManager } from "../auth/LocalAuthList";
import { StationAuthorization } from "../auth/StationAuthorization";
import { CellularModem } from "../modem/CellularModem";
import type { ModemConfig } from "../../../station-kernel/modem";
import type { StationStore, StoredStation } from "../persistence/StationStore";
import {
  buildSnapshot,
  type StationSnapshot,
} from "../../../station-kernel/snapshot";
import { connectorsPart } from "../connector/connectorsPart";
import { outboxPart } from "../transport/outboxPart";
import type { ChargePoint } from "./ChargePoint";
import type { StationState } from "../services/StationState";
import { OCPPStatus } from "../types/OcppTypes";
import { isOcpp2Version } from "../types/OcppVersion";
import type {
  ChargePointCollaborators,
  StationContext,
} from "./ChargePointCollaborators";
import type { ChargerCapabilities } from "./ChargerCapabilities";
import { WireFaults, WireFaultsError, type WireFault } from "./wireFaults";
import {
  applyStationOption,
  assertSeedApplied,
  assertSeedFitsFeatures,
} from "./seedOptions";
import { defineTariffCostKeys } from "./tariffCostKeys";
import { defineDisplayMessageKeys } from "./displayMessageKeys";
import { defineExternalLimitKeys } from "./externalLimitKeys";
import { defineNetworkFailoverKeys } from "./networkFailoverKeys";
import type { ConfigurationStore } from "./ConfigurationStore";
import type { ChargePointSimulationOptions } from "./ChargePointTypes";
import type { Connector } from "../connector/Connector";
import { MainMeter } from "./MainMeter";

/** The random streams of a station: the given ones, seeded, or the system's. */
export function rngSourceOf(
  seed: ChargePointSimulationOptions["seed"],
): RngSource {
  if (seed === undefined) return systemRngStreams;
  return typeof seed === "object" ? seed : new RngStreams(seed);
}

/** The meter at the grid connection, when the station is configured with one. */
export function createMainMeter(
  config: MainMeter["config"] | undefined,
  connectors: () => ReadonlyMap<number, Connector>,
  clock: SimClock,
): MainMeter | undefined {
  return config && new MainMeter(config, connectors, clock);
}

/** The modem of a station: its configured one, or the one a restart finds. */
export function createModem(
  cpId: string,
  config: ModemConfig | undefined,
  store: StationStore,
  state: StationState,
  stored: string | null,
): CellularModem | null {
  return config
    ? new CellularModem(cpId, config, store, state, stored)
    : CellularModem.restore(cpId, stored, store, state);
}

/**
 * The station's local authorization (#452). The policy is read on every
 * decision, so ChangeConfiguration applies at once: `configuration` is
 * assigned late in the charge point constructor and nothing reads the policy
 * before the constructor returns.
 */
export function createStationAuthorization(options: {
  readonly clock: SimClock;
  readonly configuration: () => ConfigurationStore;
  readonly logger: Logger;
  readonly state: StationState;
  readonly ocppVersion: string;
  readonly store: StationStore;
  readonly stored: StoredStation;
}): StationAuthorization {
  const configuration = options.configuration;
  const cache = new AuthorizationCache(
    options.store,
    { clock: options.clock },
    options.state,
  );
  const localList = new LocalAuthListManager(
    options.logger,
    options.state,
    options.store,
  );
  cache.restore(options.stored.authorizationCache);
  localList.restore(options.stored.localAuthList);
  return new StationAuthorization({
    cache,
    localList,
    policy: () => ({
      cacheEnabled: configuration().authorizationCacheEnabled(),
      localListEnabled: configuration().localAuthListEnabled(),
      localPreAuthorize: configuration().localPreAuthorize(),
      localAuthorizeOffline: configuration().localAuthorizeOffline(),
      allowOfflineTxForUnknownId: configuration().allowOfflineTxForUnknownId(),
      // 2.x AuthCacheCtrlr.LifeTime; a 1.6 store has no such key → null.
      cacheLifetimeSeconds: configuration().authCacheLifeTimeSeconds(),
      localListChecksExpiry: true,
    }),
    idTokenMaxLength: idTokenMaxLength(options.ocppVersion),
    clock: options.clock,
  });
}

/**
 * The end of the charge point constructor, once the configuration store
 * exists: the construction-time options are applied to it and the listeners
 * that tie it to the rest of the station are wired, in this order.
 */
export function completeConstruction(
  parts: ChargePointCollaborators,
  ctx: StationContext,
  options: {
    readonly securityProfile: number | undefined;
    readonly authorizationKey: string | undefined;
    readonly cpoName: string | undefined;
    readonly chargerCapabilities: ChargerCapabilities | undefined;
    /** #1093: the initial `WebSocketPingInterval`. */
    readonly webSocketPingIntervalSeconds?: number;
    /** #618: whether the capability profile disables an inbound action. */
    readonly isActionDisabled?: (action: string) => boolean;
  },
): void {
  const configuration = ctx.configuration();
  const seed = options.chargerCapabilities?.configuration;
  assertSeedFitsFeatures(seed, options.chargerCapabilities?.powerSharing);
  configuration.changeInterceptors.applySeed(
    seed,
    (name) => configuration.get(name) !== undefined,
  );
  if (options.securityProfile !== undefined) {
    configuration.applyChange(
      "SecurityProfile",
      String(options.securityProfile),
    );
  }
  if (options.authorizationKey !== undefined) {
    configuration.applyChange("AuthorizationKey", options.authorizationKey);
  }
  if (options.cpoName !== undefined) {
    applyStationOption(
      configuration,
      seed,
      "cpoName",
      "CpoName",
      options.cpoName,
    );
  }
  if (options.webSocketPingIntervalSeconds !== undefined) {
    // Through the key, so GetConfiguration reports it and the ping timer (set
    // below from the stored value) runs from the first open (#1093). A value
    // already stored by --state-db or ChangeConfiguration is replaced: the
    // operator asked for this one at start.
    applyStationOption(
      configuration,
      seed,
      "ws.pingIntervalSeconds",
      "WebSocketPingInterval",
      String(options.webSocketPingIntervalSeconds),
    );
  }
  parts.configWiring.wireConfigurationListeners();
  parts.configWiring.wirePowerSharing(
    options.chargerCapabilities?.powerSharing,
  );
  const ocpp2 = isOcpp2Version(ctx.ocppVersion());
  // Block I: TariffCostCtrlr, opt-in; before the monitors are restored.
  const tariffCost = options.chargerCapabilities?.tariffCost;
  if (ocpp2 && tariffCost) {
    defineTariffCostKeys(configuration, tariffCost);
  }
  // Block O: DisplayMessageCtrlr, opt-in; before the monitors are restored.
  const displayMessages = ocpp2
    ? options.chargerCapabilities?.displayMessages
    : undefined;
  if (displayMessages) {
    defineDisplayMessageKeys(configuration, ctx.ocppVersion());
  }
  // Block K (#931): the external limit reporting switches, opt-in.
  if (ocpp2 && options.chargerCapabilities?.externalLimits) {
    defineExternalLimitKeys(configuration);
  }
  // B09/B10: failover between the stored network profiles, opt-in.
  const networkFailover =
    ocpp2 && options.chargerCapabilities?.networkFailover !== undefined;
  if (networkFailover) defineNetworkFailoverKeys(configuration);
  if (ocpp2 || ctx.webSocket()) parts.configWiring.wireSecurityLog();
  if (ocpp2) {
    // 2.x: only the BasicAuthPassword (AuthorizationKey) guard; the
    // SecurityProfile prerequisites are the 1.6 ChangeConfiguration's (#704).
    parts.configWiring.wireAuthorizationKeyGuard();
    if (networkFailover) parts.configWiring.wireNetworkProfileConfiguration();
  } else if (ctx.webSocket()) {
    parts.configWiring.wireSecurityConfiguration();
  }
  // §5.2: a CP-level Unavailable set previously must survive a reboot.
  // We don't actually transition status here (no WebSocket yet); the
  // saved flag is reapplied when ChangeAvailability runs or when the
  // operator inspects the persisted state. Read before the 2.x runtime
  // values are first published, so ChargingStation.AvailabilityState
  // starts from it (#538).
  if (parts.connectorWiring.levels.station === "Inoperative") {
    ctx.setStatus(OCPPStatus.Unavailable);
  }
  if (ocpp2) {
    // Before the monitors start, so they see the values.
    publishFeatureAvailability(
      configuration,
      options.isActionDisabled ?? (() => false),
      () => ctx.stationProfiles().installed(),
    );
    // Block I is available when the station enables it (I04, I05).
    for (const key of [
      FEATURE_CTRLR_KEYS.tariffAvailable,
      FEATURE_CTRLR_KEYS.costAvailable,
    ]) {
      configuration.defineRuntimeKey(key, String(tariffCost !== undefined));
    }
    // Block O is available when the station enables it (O01-O06).
    configuration.defineRuntimeKey(
      FEATURE_CTRLR_KEYS.displayAvailable,
      String(displayMessages !== undefined),
    );
    if (displayMessages) parts.displayMessages.start(); // O01.FR.10
    parts.deviceModel.wireVariableMonitoring();
    parts.configWiring.wireCertificateEntries();
    parts.configWiring.wireClockAndLocalList();
    parts.certSwitch.watchClientIdentity();
    // Block I: follow the transactions the tariff and cost belong to.
    parts.tariffCost.wire();
  }
  assertSeedApplied(configuration, isOcpp2Version(ctx.ocppVersion()));
  installWireFaults(parts, ctx, options.chargerCapabilities?.faults);
  ctx.stationProfiles().policy = options.chargerCapabilities?.smartCharging;
  parts.boot.bootPolicy = options.chargerCapabilities?.boot;
  // A persisted override never fires onChange; the scheduler only runs
  // once a boot is Accepted (#454).
  ctx
    .clockAligned()
    .setIntervalSeconds(configuration.clockAlignedDataInterval());
  // The transaction-end history grid (#607) records whenever a transaction
  // runs, offline and before a boot is accepted included (#1048): 1.6 on the
  // ClockAlignedDataInterval grid (§3.16.2), 2.x on its own interval.
  ctx
    .txEndedAligned()
    .setIntervalSeconds(
      ocpp2
        ? configuration.alignedDataTxEndedInterval()
        : configuration.clockAlignedDataInterval(),
    );
  ctx.txEndedAligned().enable();
  if (ocpp2) parts.configWiring.applyRetryBackOff();
  // A value persisted with --state-db is in force from the first open.
  ctx.webSocket()?.setPingInterval(configuration.webSocketPingInterval());
  // #930: a suspended SIM on a cellular station keeps the link down from
  // the very first connect, also after a restart.
  ctx.cellular().reevaluateCellularLink();
}

/** `chargerCapabilities.faults`: the wire rules of an OCPP-J station. The hook
 *  is put on the socket only while a rule is in force. */
function installWireFaults(
  parts: ChargePointCollaborators,
  ctx: StationContext,
  faults: readonly WireFault[] | undefined,
): void {
  const socket = ctx.webSocket();
  if (socket === null) {
    if (faults === undefined || faults.length === 0) return;
    throw new WireFaultsError(
      "faults act on the OCPP-J connection; this station is SOAP",
    );
  }
  const wireFaults = new WireFaults(faults ?? [], {
    socket,
    clock: ctx.clock(),
    timers: ctx.timers(),
    reboot: () => {
      parts.authorizationFlow.forgetAuthorizedParents();
      parts.outage.reset("LocalReset");
    },
    disconnect: () => parts.outage.disconnect(),
    sendRaw: (raw, gen) => socket.sendRaw(raw, gen),
    generation: () => socket.currentGeneration(),
    stationValue: (path) => stationValueOf(ctx, path),
    log: (message) => ctx.logger().info(message, LogType.WEBSOCKET),
  });
  parts.wireRules.bind(wireFaults);
  if (wireFaults.armedCount > 0) wireFaults.install();
}

/** `station.connector.<n>.<field>` for a wire rule's `$from`. */
function stationValueOf(ctx: StationContext, path: string): unknown {
  const m = /^station\.connector\.(\d+)\.(\w+)$/.exec(path);
  const connector = m === null ? undefined : ctx.connectors().get(Number(m[1]));
  if (connector === undefined) return undefined;
  switch (m![2]) {
    case "transactionId": {
      const tx = connector.transaction;
      return tx ? (tx.cpTransactionId ?? tx.id) : undefined;
    }
    case "idTag":
      return connector.transaction?.tagId;
    case "meterWh":
      return connector.meterValue;
    case "status":
      return connector.status;
    default:
      return undefined;
  }
}

/**
 * The transport options and observers a WebSocket charge point sets on its
 * socket once the factory built it. `reconnectRng` is read after the client
 * options are set, as the constructor always did.
 */
export function wireSocket(
  socket: ChargePointSocket,
  options: {
    readonly wsClientOptions: WsClientOptions;
    readonly reconnectPolicy: ReconnectPolicy;
    readonly reconnectRng: () => Rng;
    readonly events: EventEmitter<ChargePointEvents>;
  },
): void {
  socket.setWsClientOptions(options.wsClientOptions);
  const reconnectRng = options.reconnectRng();
  socket.setReconnectPolicy(options.reconnectPolicy, () => reconnectRng.next());
  socket.observers.on("reconnectGaveUp", ({ attempts }) =>
    options.events.emit("gaveUp", { target: "reconnect", attempts }),
  );
  socket.observers.on("simulatedDisconnect", (fault) =>
    options.events.emit("networkFaultInjected", fault),
  );
  socket.observers.on("reconnectScheduled", (info) =>
    options.events.emit("reconnecting", info),
  );
}

/** Every log line of the charge point becomes a `log` event and goes to the
 *  log sink. */
export function routeLogEntries(
  logger: Logger,
  events: EventEmitter<ChargePointEvents>,
  sink: () => LogSink,
  cpId: string,
): void {
  logger.loggingCallback = (entry) => {
    events.emit("log", {
      timestamp: entry.timestamp,
      level: entry.level,
      type: entry.type,
      message: entry.message,
    });
    // Buffered write — the default LogRepository batches up to 50
    // entries before hitting the DB so high-frequency log lines don't
    // thrash the IndexedDB flush in the browser.
    sink().append(cpId, entry);
  };
}

/** The snapshot of `cp`: its station document with what is not a fact or is a
 *  secret left out (see `station-kernel/snapshot.ts`). */
export function snapshotOf(
  cp: Pick<
    ChargePoint,
    "stationDocument" | "ocppVersion" | "connectors" | "engine"
  >,
  configuration: ConfigurationStore,
  includeSecrets: boolean,
  outboxRows: StoredPendingMessage[],
): StationSnapshot {
  return buildSnapshot(cp.stationDocument, cp.ocppVersion, {
    isSecretVariable: (key) => configuration.isSecret(key),
    includeSecrets,
    parts: {
      connectors: connectorsPart(cp.connectors.values()),
      engine: { v: 1, data: cp.engine.persistable() },
      outbox: outboxPart(outboxRows),
    },
  });
}
