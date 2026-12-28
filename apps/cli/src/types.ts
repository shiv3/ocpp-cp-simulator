import type { BootOnReconnectMode } from "@ocpp-cp-simulator/core/cp/domain/charge-point/bootOnReconnect";
import type { WebConsoleBasicAuth } from "./server/basicAuthUsers";
import type { BootstrapPacing } from "./server/bootstrapPacing";
import type { TariffCostView } from "@ocpp-cp-simulator/contracts/tariffCost";
import type {
  MeteringWire,
  VehicleStatusWire,
} from "@ocpp-cp-simulator/contracts/events";
import type {
  OcppSecurityProfile,
  OcppTlsOptions,
} from "@ocpp-cp-simulator/core/cp/infrastructure/transport/wsUrlWithBasic";
import type { LogLimits } from "@ocpp-cp-simulator/core/cp/shared/Logger";
import type { TransportConfig } from "@ocpp-cp-simulator/core/cp/infrastructure/transport/TransportConfig";
import type { UrlDistribution } from "@ocpp-cp-simulator/core/cp/domain/transport/UrlDistribution";
import type { InboundValidationMode } from "@ocpp-cp-simulator/core/cp/domain/charge-point/ChargePoint";
import type { ChargePointCapabilityProfile } from "@ocpp-cp-simulator/core/cp/domain/charge-point/CapabilityProfile";
import type { ModemConfig } from "@ocpp-cp-simulator/core/cp/domain/modem/CellularModem";
import type { ChargerCapabilities } from "@ocpp-cp-simulator/core/cp/domain/charge-point/ChargerCapabilities";
import type { StationTopologyConfig } from "@ocpp-cp-simulator/core/cp/domain/topology/stationTopologyConfig";
import type { MeterValueDecimalSeparator } from "@ocpp-cp-simulator/core/cp/domain/connector/meterQuirks";
import type {
  IdTagDistribution,
  IdTagTypes,
} from "@ocpp-cp-simulator/core/cp/domain/auth/IdTagPool";
import type { Labels } from "@ocpp-cp-simulator/contracts/labels";
import type { TlsTrustConfig } from "@ocpp-cp-simulator/core/cp/domain/security/tlsTrust";
import type {
  DisplayMessageWire,
  ModemWire,
} from "@ocpp-cp-simulator/contracts/events";
import type { JsonObject } from "@ocpp-cp-simulator/contracts/behavior";
import type { ElectricalLimitSnapshotWire } from "@ocpp-cp-simulator/contracts/methods/electricalMethods";

export interface SoapTunnelConfig {
  readonly provider: "ngrok";
  /** `--ngrok-auth-token`; never logged, handed to ngrok via its environment. */
  readonly authToken: string | null;
  /** `--ngrok-domain`: reserved domain requested from ngrok. */
  readonly domain: string | null;
  /** `--ngrok-api-url`: attach to a running agent instead of spawning one. */
  readonly apiUrl: string | null;
  /**
   * `--soap-tunnel-port`: local port of the SOAP-only listener the tunnel
   * forwards to. 0 (the default) picks a free port, which is fine when the
   * daemon spawns the agent; an attached agent forwards to a port configured
   * where it runs, so attach mode requires an explicit one.
   */
  readonly localPort: number;
}

export interface CLIOptions {
  /** `--behavior <file>`, repeatable: behavior code loaded at start. */
  readonly behaviorFiles: readonly string[];
  /** `--allow-behavior-code`: the daemon's explicit opt-in to run it. */
  readonly allowBehaviorCode: boolean;
  /**
   * `--use-behavior <id>`, repeatable: the ids of the loaded behaviors the
   * charge points this process bootstraps run. Empty: all of them.
   */
  readonly useBehaviors?: readonly string[];
  /**
   * `--behavior-params <id>=<json file or inline json>`, repeatable: params
   * for the behaviors (a loaded one or a built-in `default.*`) the charge
   * points this process bootstraps run. JSON only.
   */
  readonly behaviorParams?: Readonly<Record<string, JsonObject>>;
  /** `--watch-behaviors`: reload a behavior file when it changes. */
  readonly watchBehaviors?: boolean;
  /** `--allow-behavior-reload`: the daemon answers the `behavior.reload` method. */
  readonly allowBehaviorReload?: boolean;
  /** `--event-seq`: daemon stamps cp events with a per-charge-point `seq`. */
  readonly eventSeq?: boolean;
  readonly wsUrl: string;
  readonly cpId: string | null;
  /**
   * How many charge points `--cp-id` stands for. 1 (the default) keeps the
   * historical single-CP behaviour; above 1 the daemon bootstraps a fleet
   * whose ids come from `cpIdPattern`.
   */
  readonly cpCount: number;
  /**
   * Id template for a fleet, e.g. `CP{n:03}`. Defaults to `<cpId>{n:03}` so
   * `--cp-id CP --cp-count 3` yields CP001..CP003.
   */
  readonly cpIdPattern: string | null;
  /**
   * `--blueprint <file>`, repeatable (#331): read-only blueprints, e.g. the
   * documented samples under `docs/examples/blueprints/`.
   */
  readonly blueprintFiles: readonly string[];
  /** `--fleet-template <file>`, repeatable (#445). */
  readonly fleetTemplateFiles: readonly string[];
  /** Startup pacing flags (#610); absent: the defaults (8 at once, no delay). */
  readonly bootstrapPacing?: BootstrapPacing;
  /**
   * `--label key=value` (#472): labels every bootstrapped charge point is
   * created with. A charge point restored from `--state-db` keeps its own.
   */
  readonly labels?: Labels;
  /**
   * `--soap-callback-url` as given, before `resolveSoapCallbackUrl` folded it
   * together with the public base. A fleet has to re-derive the callback per
   * charge point, so it needs the inputs, not just the resolved result.
   */
  readonly soapCallbackUrlExplicit: string | null;
  readonly soapPublicBaseUrl: string | null;
  /**
   * #458: `--oed-base-url`, the Open EV Directory API the daemon imports
   * vehicles from. `OED_BASE_URL` is read at startup when this is null.
   */
  readonly oedBaseUrl: string | null;
  /**
   * #458: `--oed-api-key-file`, a file holding the API key. There is no flag
   * carrying the key itself; see `vehicleCatalogConfig.ts`.
   */
  readonly oedApiKeyFile: string | null;
  /**
   * `--soap-tunnel ngrok` with its `--ngrok-*` options, or null (#183):
   * expose the SOAP callback endpoint through a tunnel and derive the public
   * base from it. parseArgs refuses it alongside an explicit callback /
   * public base URL.
   */
  readonly soapTunnel: SoapTunnelConfig | null;
  /**
   * `--time-scale <N>`: the charge points of this process run on a clock N
   * times faster than the wall clock. Absent: 1. Process-wide, not persisted.
   */
  readonly timeScale?: number;
  /**
   * `--time-origin <ISO>`: the instant (epoch ms) the process clock starts at;
   * with no `--time-scale` it runs at 1. Absent: the wall time of the start.
   */
  readonly timeOrigin?: number;
  /**
   * `--time-mode stepped` (#1622): the process clock moves only when the
   * control plane says so (`clock.advance`); `--time-origin` is its start.
   * Not combinable with `--time-scale`.
   */
  readonly timeMode?: "stepped" | "real";
  /** Serve `GET /metrics` (Prometheus text exposition) in server mode. */
  readonly metrics: boolean;
  /**
   * Serve `/metrics` outside the Basic Auth gate. Implies `metrics`. Opt-in:
   * unlike the health path, the gate covers `/metrics` by default because it
   * exposes fleet size and traffic shape.
   */
  readonly metricsNoAuth: boolean;
  /**
   * Server mode: re-read the idTag and scenario files this process loaded when
   * they change on disk (#314). Off by default — a daemon that silently
   * re-reads files under the operator is surprising, and the agent-driven
   * workflows go through the control plane instead.
   *
   * **Refused**, not ignored, outside a server mode and alongside a client mode
   * (`--send`, `--stop`, `--events`): the watcher lives in the daemon, so a
   * flag that cannot take effect is an error.
   *
   * The two watched kinds behave differently on purpose. An **idTag pool
   * applies live** — it is drawn once per session, so a transaction already
   * under way keeps the tag it presented and only the next draw sees the new
   * list. A **scenario reload is held** while the connector has an open
   * transaction *or* a run of that scenario is in flight, and installed when
   * that session ends.
   */
  readonly watch: boolean;
  readonly connectors: number;
  readonly jsonMode: boolean;
  readonly daemon: boolean;
  readonly send: string | null;
  /** `--station-values <file>`: per-station rows for `--send` cp.create_many. */
  readonly stationValuesFile: string | null;
  readonly events: boolean;
  readonly stop: boolean;
  readonly basicAuth: {
    readonly username: string;
    readonly password: string;
  } | null;
  /** Optional Basic Auth gate for the HTTP web console and non-health HTTP.
   *  Unrelated to `basicAuth` above (which is for the *outgoing* CP →
   *  CSMS WebSocket). When set, every request to the daemon's HTTP server
   *  except the configured health path must carry a matching
   *  `Authorization: Basic <base64(user:pass)>` header; otherwise the
   *  server returns 401 + `WWW-Authenticate: Basic realm="..."` so
   *  browsers prompt for credentials. Socket.IO authenticates in its
   *  handshake. */
  readonly webConsoleBasicAuth: WebConsoleBasicAuth | null;
  readonly vendor: string;
  /** Overrides of the BootNotification fields (a `suite run` profile's `station.serial`); absent: the defaults. */
  readonly bootNotification?: { readonly chargePointSerialNumber?: string };
  readonly model: string;
  readonly ocppVersion?: string;
  readonly scenario: string | null;
  readonly scenarioTemplate: string | null;
  /** Path to a JSON file containing a cpId-independent scenario template.
   *  Each entry in `scenarioConnectors` instantiates an independent copy. */
  readonly scenarioTemplateFile: string | null;
  /** Raw connector selector: "all" | "1,2,3" | "1". Resolved at startup
   *  once the bootstrap CP's connector count is known. */
  readonly scenarioConnector: string;
  readonly httpPort: number | null;
  readonly httpHost: string;
  readonly unixSocket: string | null;
  readonly httpUrl: string | null;
  /** Basic Auth credentials the CLI *client* modes (`--send` / `--stop` /
   *  `--events`) send to a daemon that was started with
   *  `--web-console-basic-auth-*`. Set via `--http-basic-auth-user/pass`.
   *  Null = send no Authorization header. */
  readonly httpBasicAuth: {
    readonly username: string;
    readonly password: string;
  } | null;
  readonly allEvents: boolean;
  /** Explicit opt-out for the startup guard that blocks unauthenticated
   *  non-loopback daemon binds. Use only on trusted networks. */
  readonly unsafeRemote: boolean;
  readonly corsOrigins: ReadonlyArray<string>;
  /** When true, the same-origin CORS default also trusts a reverse proxy's
   *  `X-Forwarded-Proto`/`X-Forwarded-Host` to reconstruct the public origin.
   *  Only safe when a trusted proxy sets those headers (the daemon must not be
   *  reachable directly). Set by `--trust-forwarded-headers`. */
  readonly trustForwardedHeaders: boolean;
  /** `--allowed-host` (repeatable): Host names the daemon answers to besides
   *  IP literals and `localhost` (#620). Empty = no Host check. */
  readonly allowedHosts: ReadonlyArray<string>;
  /** `--trusted-proxy` (repeatable): IPs / CIDRs whose forwarding headers are
   *  believed (#620). Empty = `--trust-forwarded-headers` believes any peer. */
  readonly trustedProxies: ReadonlyArray<string>;
  /** `--require-tls`: refuse non-loopback clients not carried over TLS (#620). */
  readonly requireTls: boolean;
  /** `--rate-limit-per-ip`: requests per second per client IP; 0 = off (#620). */
  readonly rateLimitPerIp: number;
  /** `--rate-limit-max-ips`: client IPs tracked by the limiter (#620). */
  readonly rateLimitMaxIps: number;
  /** `--log-level`: drop console / file lines below this level (#621). */
  readonly logLevel: "debug" | "info" | "warn" | "error" | null;
  /** `--log-file`: copy console log lines into this file (#621). */
  readonly logFile: string | null;
  /** `--log-max-size`: rotate the log file past this many bytes (#621). */
  readonly logMaxBytes: number | null;
  /** `--log-to-stderr`: with `--json`, print log lines on stderr so stdout is pure JSON Lines (#1088). */
  readonly logToStderr: boolean;
  /** `--log-rotate-daily`: rotate the log file when the date changes (#621). */
  readonly logRotateDaily: boolean;
  /** `--log-keep`: rotated log files to keep (#621). */
  readonly logKeep: number;
  /** `--shutdown-stop-transactions`: stop running transactions on SIGINT /
   *  SIGTERM and wait for the CSMS to answer (#622). */
  readonly shutdownStopTransactions: boolean;
  /** `--shutdown-wait-ms`: longest wait for those answers (#622). */
  readonly shutdownWaitMs: number;
  /** `false` after `--no-connect-restored` (#622). */
  readonly connectRestored: boolean;
  /** `--cp-bulk-wait-ms`: per-charge-point wait of `cp.bulk` (#622). */
  readonly cpBulkWaitMs: number;
  /** Absolute or relative path of a directory the daemon serves as static
   *  files (SPA-aware). Null disables static hosting. */
  readonly serveStatic: string | null;
  /** TCP port for the bundled web console. When set, the daemon stands up
   *  an HTTP listener on this port serving socket.io, health, and the UI. May
   *  share a port with `httpPort` (one listener) or use its own. */
  readonly webConsolePort: number | null;
  /** Filesystem path for the SQLite state DB. When set, ConfigurationStore
   *  overrides, charging-profile availability, scenario state, and the
   *  pending-message queue all persist there across daemon restarts. When
   *  `null`, the daemon runs entirely in memory (lost on exit) — useful
   *  for tests and one-off CSMS probes. */
  readonly stateDb: string | null;
  /** `--log-max-lines-per-cp` and `--log-max-lines`: the log lines kept in
   *  memory, per charge point and of all together. 0 is no limit. */
  readonly logLimits: LogLimits;
  /** `--log-db-max-rows-per-cp` / `OCPP_CP_LOG_DB_MAX_ROWS_PER_CP`: per-charge-
   *  point cap of persisted log rows. Unset keeps the 10,000 default; values
   *  below 100 are raised to 100. */
  readonly logDbMaxRowsPerCp?: number;
  /** `--rpc-rate-limit`: control-plane calls per second of one connection. */
  readonly rpcRatePerSec?: number;
  /** Console log format. `"plain"` (default) writes the legacy
   *  `[timestamp] [LEVEL] [TYPE] message` lines; `"json"` writes one JSON
   *  object per line for structured-log collectors. */
  readonly logFormat: "plain" | "json";
  /** Absolute path the daemon serves the health-check JSON on. Default
   *  `/v1/healthz`. Made configurable so deployments behind a proxy that
   *  reserves specific paths (e.g. Google Front End in front of Cloud Run)
   *  can move the endpoint off a conflicting path. The same value must be
   *  set as `VITE_HEALTH_PATH` at UI build time so the browser auto-detect
   *  probe targets the same endpoint. */
  readonly healthPath: string;
  /** Repeatable `--header KEY:VALUE` — extra HTTP headers attached to
   *  the WS upgrade. CLI runtime only. See ChargePointInitOptions. */
  readonly extraWsHeaders: Record<string, string>;
  /** Repeatable `--ws-subprotocol TOKEN` — extra subprotocols appended
   *  to the OCPP version subprotocol in the WS upgrade. */
  readonly extraWsSubprotocols: ReadonlyArray<string>;
  /** OCPP 1.5 SOAP callback URL advertised in WS-Addressing From. */
  readonly soapCallbackUrl: string | null;
  /** Base path reserved for the later CSMS→CP SOAP callback server. */
  readonly soapPath: string;
  readonly securityProfile?: OcppSecurityProfile;
  readonly authorizationKey?: string;
  readonly cpoName?: string;
  /** `--tx-updated-meter-values` (#347). See ChargePointInitOptions. */
  readonly txUpdatedMeterValues?: boolean;
  /** `--inbound-validation` (#593). See ChargePointInitOptions. */
  readonly inboundValidation?: InboundValidationMode;
  /** `--reservation-authorize-id-tag` (#595). See ChargePointInitOptions. */
  readonly reservationAuthorizeIdTag?: boolean;
  /** `--meter-value-decimal-separator` (#1133). See ChargePointInitOptions. */
  readonly meterValueDecimalSeparator?: MeterValueDecimalSeparator;
  /** `--empty-meter-values` (#1134). See ChargePointInitOptions. */
  readonly emptyMeterValues?: boolean;
  /** `--boot-on-reconnect`. See ChargePointInitOptions. */
  readonly bootOnReconnect?: BootOnReconnectMode;
  /** `--reconnect-*` and `--boot-retry-limit` (#609). */
  readonly transport?: TransportConfig;
  readonly capabilityProfile?: ChargePointCapabilityProfile;
  /** Charger-side delivery caps per connector (#327). */
  readonly chargerCapabilities?: ChargerCapabilities;
  /** How the connectors group into EVSEs (#628). */
  readonly topology?: StationTopologyConfig;
  readonly tls?: OcppTlsOptions;
  readonly tlsCaPath?: string;
  readonly tlsCertPath?: string;
  readonly tlsKeyPath?: string;
  readonly insecureTlsKeyPerms: boolean;
  /** Filesystem path to append every OCPP wire message to as a JSONL trace
   *  record (docs/concepts/trace-format.md), streamed live during the run. `null`
   *  (default) disables trace output entirely. */
  readonly traceOutput: string | null;
}

export interface ChargePointInitOptions {
  readonly cpId: string;
  /**
   * The identity this station uses towards its CSMS (URL path segment, Basic
   * username, SOAP chargeBoxIdentity, `ChargePointIdentity`) when it differs
   * from `cpId`, the process-wide key. It lets two stations that two operators
   * know under the same identity run in one process. Absent: `cpId` is the
   * identity, exactly as before.
   */
  readonly ocppIdentity?: string;
  /**
   * The supervision URL in play. When `supervisionUrls` is set this is the
   * first of them; the transport picks per connection attempt, so this is what
   * gets persisted and reported rather than what is necessarily connected.
   */
  readonly wsUrl: string;
  /** All supervision URLs, when more than one was given. OCPP-J only. */
  readonly supervisionUrls?: readonly string[];
  readonly urlDistribution?: UrlDistribution;
  /** OCPP 1.6J inbound CALL payload validation (#593). Default `warn`. */
  readonly inboundValidation?: InboundValidationMode;
  /** OCPP 1.6 ReserveNow authorizes the idTag first (#595). Default false. */
  readonly reservationAuthorizeIdTag?: boolean;
  /** OCPP 1.6 meter values with a decimal comma (#1133). Default ".". */
  readonly meterValueDecimalSeparator?: MeterValueDecimalSeparator;
  /** Periodic / clock-aligned samples with no sampled values (#1134). */
  readonly emptyMeterValues?: boolean;
  /** When a reconnect boots: "spec" (default), "always" or "never". */
  readonly bootOnReconnect?: BootOnReconnectMode;
  /** Transport settings (#609): reconnect policy. Persisted. */
  readonly transport?: TransportConfig;
  readonly capabilityProfile?: ChargePointCapabilityProfile;
  /** Charger-side delivery caps per connector (#327). Persisted. */
  readonly chargerCapabilities?: ChargerCapabilities;
  /** How the connectors group into EVSEs (#628). */
  readonly topology?: StationTopologyConfig;
  /** Cellular modem and SIM (#928): initial state. The live state is persisted
   *  by the modem itself (`kv` row `modem:<cpId>`), not in this record. */
  readonly modem?: ModemConfig;
  /**
   * Resolved idTags this charge point draws from when a call names none. The
   * `file` form is resolved at creation, so what is stored and persisted is
   * always the list itself — a file that changes later does not change a
   * running charge point unless the daemon was started with `--watch` (#314).
   */
  readonly idTags?: readonly string[];
  /** `IdToken.type` per pool tag, for the entries that declared one
   *  (NEED-34); persisted inside `id_tags` as `{ idToken, type }` objects. */
  readonly idTagTypes?: IdTagTypes;
  /**
   * The `idTagPool.file` this charge point's `idTags` were read from, when it
   * came from a file rather than an inline list (#314).
   *
   * Persisted so a daemon restarted with `--watch` and `--state-db` can watch
   * the same file again; without it a restored charge point would come back
   * holding the tags but unwatched, which is the silent half-feature the flag
   * exists to avoid.
   */
  readonly idTagFile?: string;
  readonly idTagDistribution?: IdTagDistribution;
  readonly connectors: number;
  readonly vendor: string;
  readonly model: string;
  readonly basicAuth: {
    readonly username: string;
    readonly password: string;
  } | null;
  readonly ocppVersion?: string;
  readonly bootNotification?: {
    readonly firmwareVersion?: string;
    readonly chargePointSerialNumber?: string;
    readonly chargeBoxSerialNumber?: string;
    readonly meterSerialNumber?: string;
    readonly meterType?: string;
    readonly iccid?: string;
    readonly imsi?: string;
  };
  /** Extra HTTP headers attached to every WS upgrade request (CLI runtime
   *  only — the browser WebSocket constructor can't set arbitrary headers).
   *  Useful for driving a header-routing proxy in front of the CSMS. */
  readonly extraWsHeaders?: Record<string, string>;
  /** Extra Sec-WebSocket-Protocol tokens appended after the OCPP version
   *  subprotocol. OCPP servers pick the first recognised version token
   *  (ocpp1.6 / ocpp2.0.1) and ignore the rest, so any extras are visible
   *  to upstream routers but harmless for OCPP negotiation. */
  readonly extraWsSubprotocols?: ReadonlyArray<string>;
  /** For OCPP 1.5 SOAP, the CSMS CentralSystemService URL. Defaults to wsUrl. */
  readonly centralSystemUrl?: string;
  /** For OCPP 1.5 SOAP, the CP ChargePointService callback URL in WS-A From. */
  readonly soapCallbackUrl?: string;
  /**
   * `soapCallbackUrl` was not given but derived by the registry from the
   * daemon's SOAP public base (`--soap-public-base-url` or the tunnel of
   * `--soap-tunnel`). Such a URL is never persisted: a free-tier tunnel URL
   * changes between runs, so it is re-derived from the current base each
   * time the charge point is instantiated (#183).
   */
  readonly soapCallbackUrlDerived?: boolean;
  /** Base path reserved for the later CSMS→CP SOAP callback server. */
  readonly soapPath?: string;
  readonly securityProfile?: OcppSecurityProfile;
  readonly authorizationKey?: string;
  readonly cpoName?: string;
  /**
   * OCPP 2.x: the meter-value scheduler's samples taken during a transaction
   * ride TransactionEvent(Updated, MeterValuePeriodic) instead of MeterValues
   * (#347). Absent means off.
   */
  readonly txUpdatedMeterValues?: boolean;
  readonly tls?: OcppTlsOptions;
  readonly tlsCaPath?: string;
  /** Registry roots this charge point trusts instead of the defaults (#1144). */
  readonly tlsTrust?: TlsTrustConfig;
  readonly tlsCertPath?: string;
  readonly tlsKeyPath?: string;
  /**
   * Operator labels (#446). Metadata only: nothing in the charge point reads
   * them, which is why `cp.labels.set` can replace them without a rebuild.
   */
  readonly labels?: Labels;
  /**
   * Ids of the loaded behaviors (`--behavior`) this charge point runs. Absent:
   * every loaded behavior. Ids only; the code was loaded from a local file at
   * start.
   */
  readonly behaviors?: readonly string[];
  /**
   * Params the selection sets on behaviors, by behavior id (a loaded one or a
   * built-in `default.*`); JSON only, checked against each behavior's params
   * schema. Absent: every behavior runs with its defaults.
   */
  readonly behaviorParams?: Readonly<Record<string, JsonObject>>;
}

export interface JsonCommand {
  readonly id?: string;
  readonly command: string;
  readonly params?: Record<string, unknown>;
}

export interface JsonResponse {
  readonly id: string | null;
  readonly ok: boolean;
  readonly data?: unknown;
  readonly error?: string;
}

export interface JsonEvent {
  readonly event: string;
  readonly data: unknown;
  readonly timestamp: string;
}

// Re-exported for use across server/browser snapshots. The snapshot fields are
// intentionally untyped beyond `unknown`/`Record` at this layer so the wire
// shape stays JSON-friendly; consumers narrow them to their domain types.
export interface ConnectorStatus {
  readonly id: number;
  readonly status: string;
  readonly availability: string;
  readonly meterValue: number;
  readonly transactionId: number | null;
  readonly soc: number | null;
  readonly mode: string;
  readonly autoResetToAvailable: boolean;
  readonly autoMeterValueConfig: Record<string, unknown> | null;
  readonly evSettings: Record<string, unknown> | null;
  readonly chargingProfile: Record<string, unknown> | null;
  readonly chargingProfiles: ReadonlyArray<Record<string, unknown>>;
  readonly transactionStartTime: string | null;
  readonly transactionTagId: string | null;
  readonly transactionBatteryCapacityKwh: number | null;
  /** The EV and cable state (#453). */
  readonly evConnection?:
    "disconnected" | "connected-ready" | "connected-not-ready";
  /** OCPP 2.x block I: the tariff and cost the CSMS sent; absent if none. */
  readonly tariffCost?: TariffCostView;
  /** External electrical limits (#931); only while one is active. */
  readonly electricalLimit?: ElectricalLimitSnapshotWire;
  /** What the vehicle behavior wants (#835); absent without one. */
  readonly vehicle?: VehicleStatusWire;
  /** The power and what feeds the register; see `meteringWireSchema`. */
  readonly metering?: MeteringWire;
}

export interface ChargePointStatus {
  readonly id: string;
  readonly status: string;
  readonly error: string;
  readonly connectors: ReadonlyArray<ConnectorStatus>;
  /** §4.6 Heartbeat state. `intervalSeconds=0` means the CSMS has not
   *  configured a heartbeat (or set it to 0). `lastSentAt` is an ISO-8601
   *  string, or null if no Heartbeat.req has been sent since the daemon
   *  started. Included so the browser can show "last heartbeat 30s ago"
   *  without a separate request. */
  readonly heartbeat?: {
    readonly intervalSeconds: number;
    readonly lastSentAt: string | null;
  };
  /** Network simulation summary: { enabled, manualRuleIds } when a config has
   *  been applied, null for SOAP CPs or when no config has been applied. */
  readonly networkSim?: { enabled: boolean; manualRuleIds: string[] } | null;
  /** Cellular modem and SIM, identifiers masked (#928); absent without a modem model. */
  readonly modem?: ModemWire;
  /** OCPP 2.x display messages (O01-O06); absent when none is stored. */
  readonly displayMessages?: DisplayMessageWire[];
  /** Snapshot of the init the CP was constructed with. Surfaced so the
   *  web console can prefill the "Edit CP" modal in Remote mode without
   *  needing a second roundtrip — local-mode persistence is already in
   *  the browser, so this field is only meaningful when talking to the
   *  daemon. Optional for back-compat with older daemons. */
  readonly config?: {
    readonly wsUrl: string;
    readonly connectors: number;
    readonly vendor: string;
    readonly model: string;
    readonly basicAuth: {
      readonly username: string;
      readonly password?: string;
    } | null;
    readonly centralSystemUrl?: string;
    readonly soapCallbackUrl?: string;
    /** See ChargePointInitOptions.soapCallbackUrlDerived. */
    readonly soapCallbackUrlDerived?: boolean;
    readonly soapPath?: string;
    readonly ocppIdentity?: string;
    readonly securityProfile?: OcppSecurityProfile;
    readonly cpoName?: string;
    readonly txUpdatedMeterValues?: boolean;
    readonly inboundValidation?: InboundValidationMode;
    readonly reservationAuthorizeIdTag?: boolean;
    readonly meterValueDecimalSeparator?: MeterValueDecimalSeparator;
    readonly emptyMeterValues?: boolean;
    readonly bootOnReconnect?: BootOnReconnectMode;
    readonly capabilityProfile?: ChargePointCapabilityProfile;
    readonly transport?: TransportConfig;
    readonly chargerCapabilities?: ChargerCapabilities;
    /** How the connectors group into EVSEs (#628). */
    readonly topology?: StationTopologyConfig;
    readonly tlsCaPath?: string;
    readonly tlsTrust?: TlsTrustConfig;
    readonly tlsCertPath?: string;
    readonly tlsKeyPath?: string;
    readonly ocppVersion?: string;
    readonly bootNotification: {
      readonly firmwareVersion?: string;
      readonly chargePointSerialNumber?: string;
      readonly chargeBoxSerialNumber?: string;
      readonly meterSerialNumber?: string;
      readonly meterType?: string;
      readonly iccid?: string;
      readonly imsi?: string;
    } | null;
    readonly labels?: Labels;
    readonly behaviors?: readonly string[];
    readonly behaviorParams?: Readonly<Record<string, JsonObject>>;
  };
}
