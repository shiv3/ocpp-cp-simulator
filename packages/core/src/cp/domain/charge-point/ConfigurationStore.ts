import type {
  ArrayConfigurationKey,
  ArrayConfigurationValue,
  BooleanConfigurationKey,
  BooleanConfigurationValue,
  Configuration,
  ConfigurationKey,
  ConfigurationKeyType,
  ConfigurationValue,
  ConfigurationValueType,
  IntegerConfigurationKey,
  IntegerConfigurationValue,
  StringConfigurationKey,
  StringConfigurationValue,
} from "./Configuration";
import { ConfigurationKeys, defaultConfiguration } from "./Configuration";
import type { ChargePoint } from "./ChargePoint";
import { StationState } from "../services/StationState";
import {
  clearValues,
  currentValue,
  setActual,
  setDerived,
  type VariablesState,
} from "../../../station-kernel/variables";
import { CHARGE_POINT_IDENTITY_KEY } from "./chargePointIdentity";
import { ConfigurationChangeInterceptors } from "./configurationChangeInterceptors";
import {
  isSignedMeterMode,
  type SignedMeterMode,
} from "../connector/SignedMeterData";
import type { StoredConfigurationOverride } from "../persistence/ConfigurationOverrideRepository";
import { noDatabaseStationStore } from "../persistence/noDatabaseRepositories";
import type { StationStore } from "../persistence/StationStore";
import {
  PARSE_FAILED,
  isConfigurationValueValid,
  isValueAssignable,
  parseValue,
} from "./configurationValueParsing";
import { ACCESS_KEYS, ACCESS_KEY_NAMES } from "./configurationAccessKeys";

/**
 * Status returned from a ChangeConfiguration.req attempt. Mirrors
 * OCPP 1.6 §5.3 / §7.22 ConfigurationStatus.
 */
/** A check of a new value of one key: `false` refuses it. */
export type ChangeGuard = (
  current: ConfigurationValue["value"],
  next: ConfigurationValue["value"],
) => boolean;

export type ConfigurationChangeStatus =
  "Accepted" | "Rejected" | "RebootRequired" | "NotSupported";

/**
 * Subset of keys whose effects only take hold after a reboot. ChangeConfiguration
 * still stores the value (so subsequent GetConfiguration reports it), but the
 * live behaviour stays unchanged until the next BootNotification cycle.
 */
const REBOOT_REQUIRED_KEYS = new Set<string>([
  "ChargingScheduleMaxPeriods", // pre-allocated array sizes etc.
  // A SecurityProfile change needs a reconnect; a charge point with a
  // transport that applies it installs a guard for it (#724) and answers
  // `Accepted` instead. One without (OCPP-S) keeps answering RebootRequired.
  "SecurityProfile",
  // (Extend as additional reboot-sensitive keys are wired in.)
]);

/**
 * One-shot listener type used by `ConfigurationStore.onChange`. The store
 * fires it whenever a value mutates (via `set` or `applyMany`); the
 * subscriber is expected to push the new value into whichever subsystem
 * actually implements the behaviour (HeartbeatService, MeterValueScheduler,
 * …).
 */
export type ConfigurationChangeListener = (
  key: string,
  value: ConfigurationValueType,
) => void;

/**
 * In-memory keyed store for OCPP standard Configuration Keys, with
 * persistence (via the injected {@link ConfigurationOverrideRepository})
 * and listener fan-out. Replaces the previous stateless `defaultConfiguration`
 * function.
 *
 * Lookup is by canonical key name (e.g. `"HeartbeatInterval"`); the store
 * knows the type and `readonly` flag from the original `ConfigurationKey`
 * definitions in `ConfigurationKeys`.
 *
 * Overrides written via {@link applyChange} are saved JSON-encoded through
 * the repository (the `configuration` table with `--state-db`). When it is
 * null (legacy / test path) the store stays in-memory only.
 */
export class ConfigurationStore {
  /** The definition of each key, in listing order, with the value it starts
   *  with (or, for a live or runtime key, the value the station derived). The
   *  value a key has now is the Actual value in the `variables` slice of the
   *  station document when one was set, else this one: see {@link entryOf}. */
  private readonly store: StationStore;
  private readonly defs = new Map<string, ConfigurationValue>();
  private readonly listeners = new Set<ConfigurationChangeListener>();
  /** Keys published by `defineRuntimeKey` / `defineRuntimeIntegerKey`. */
  private readonly runtimeKeys = new Set<string>();
  /** Runtime string keys read live from a supplier (`defineLiveKey`). */
  private readonly liveKeys = new Map<string, () => string>();
  /** Per-key checks run by `applyChange` before a value is stored. */
  private readonly changeGuards = new Map<string, ChangeGuard>();
  /** #924: handlers that answer a ChangeConfiguration of a key themselves. */
  readonly changeInterceptors = new ConfigurationChangeInterceptors();

  /** `store` is bound to the charge point (#878); the default keeps the
   *  overrides in memory only. `stored` are the rows to put back at start. */
  constructor(
    initial: Configuration,
    store: StationStore | null = null,
    private readonly station: StationState = new StationState(),
    stored?: readonly StoredConfigurationOverride[],
  ) {
    this.store = store ?? noDatabaseStationStore();
    for (const entry of initial) this.defs.set(entry.key.name, entry);
    for (const { key: name, value: raw } of stored ?? this.store.overrides()) {
      this.applyStoredOverride(name, raw);
    }
    this.syncAccess();
  }

  /** The raw stored override of `name`, or null (identity rename, #924). */
  storedOverride(name: string): string | null {
    return this.store.override(name);
  }

  /** The raw stored overrides (a rebuild carries them over, #924). */
  storedOverrides(): StoredConfigurationOverride[] {
    return this.store.overrides();
  }

  /** Store a raw (already encoded) override of `name`; best effort. */
  storeOverride(name: string, value: string): void {
    try {
      this.store.changed({ slice: "configuration", key: name, value });
    } catch (err) {
      console.error("Failed to persist config override:", err);
    }
  }

  /** Build a store from the canonical defaults plus any persisted overrides. */
  static forChargePoint(
    cp: ChargePoint,
    store?: StationStore | null,
    station?: StationState,
    stored?: readonly StoredConfigurationOverride[],
  ): ConfigurationStore {
    return new ConfigurationStore(
      defaultConfiguration(cp),
      store,
      station,
      stored,
    );
  }

  /** The entry of `name` as it is now: its definition with the value the
   *  station document holds for it, if any. */
  private entryOf(name: string): ConfigurationValue | undefined {
    const def = this.defs.get(name);
    if (!def) return undefined;
    const actual = currentValue(this.station.get("variables"), name);
    return actual === undefined
      ? def
      : ({ key: def.key, value: actual } as ConfigurationValue);
  }

  /** Change the `variables` slice with a pure function of the kernel. */
  private change(
    step: (current: VariablesState | undefined) => VariablesState | undefined,
  ): void {
    this.station.apply("variables", (current) => ({
      next: step(current),
      result: undefined,
    }));
  }

  /** All entries the store currently knows about (defaults + overrides). */
  all(): Configuration {
    this.refreshLive();
    return Array.from(
      this.defs.keys(),
      (name) => this.entryOf(name) as ConfigurationValue,
    );
  }

  /** Entries safe for read surfaces such as GetConfiguration and debug dumps. */
  allRedacted(): Configuration {
    return this.all().map(redactConfigurationValue);
  }

  /** Return entries for the requested keys; missing keys are listed in `unknown`. */
  read(keys: string[]): { known: Configuration; unknown: string[] } {
    this.refreshLive();
    if (keys.length === 0) {
      return { known: this.all(), unknown: [] };
    }
    const known: Configuration = [];
    const unknown: string[] = [];
    for (const name of keys) {
      const entry = this.entryOf(name);
      if (entry) {
        known.push(entry);
      } else {
        unknown.push(name);
      }
    }
    return { known, unknown };
  }

  /** Read entries with write-only values blanked for OCPP/wire/debug output. */
  readRedacted(keys: string[]): { known: Configuration; unknown: string[] } {
    const { known, unknown } = this.read(keys);
    return { known: known.map(redactConfigurationValue), unknown };
  }

  /** JSON.stringify(ConfigurationStore) must not expose write-only values. */
  toJSON(): Configuration {
    return this.allRedacted();
  }

  /** Names of the keys whose value is a stored override (#925). */
  persistedOverrideKeys(): string[] {
    try {
      return this.store
        .overrides()
        .map((o) => o.key)
        .filter((name) => this.defs.has(name));
    } catch {
      return [];
    }
  }

  /** Raw lookup. Returns `undefined` for unknown keys. */
  get(name: string): ConfigurationValue | undefined {
    this.refreshLive(name);
    return this.entryOf(name);
  }

  /** Whether the value of `name` is a credential (its definition says so). */
  isSecret(name: string): boolean {
    return this.defs.get(name)?.key.secret === true;
  }

  isWriteOnly(name: string): boolean {
    const entry = this.entryOf(name);
    return entry ? isWriteOnlyConfigurationKey(entry.key) : false;
  }

  /** Whether the operator may write `name` although it is read-only for the
   *  CSMS because its access key says so (#922). */
  isOperatorWritable(name: string): boolean {
    return ACCESS_KEYS.has(name) || ACCESS_KEY_NAMES.has(name);
  }

  /** Typed getters for the common shapes. Returns `undefined` when missing or wrong type. */
  getInteger(name: string): number | undefined {
    const entry = this.entryOf(name);
    if (!entry || entry.key.type !== "integer") return undefined;
    return entry.value as number;
  }

  getBoolean(name: string): boolean | undefined {
    const entry = this.entryOf(name);
    if (!entry || entry.key.type !== "boolean") return undefined;
    return entry.value as boolean;
  }

  getString(name: string): string | undefined {
    const entry = this.entryOf(name);
    if (!entry || entry.key.type !== "string") return undefined;
    return entry.value as string;
  }

  getArray(name: string): string[] | undefined {
    const entry = this.entryOf(name);
    if (!entry || entry.key.type !== "array") return undefined;
    return entry.value as string[];
  }

  /** 2.x `TxCtrlr.TxStartPoint` (#697); `Authorized` when absent. */
  txStartPoint(): string[] {
    return this.getArray("TxStartPoint") ?? ["Authorized"];
  }

  /** 2.x `TxCtrlr.TxStopPoint` (#697); `Authorized,EVConnected` when absent. */
  txStopPoint(): string[] {
    return this.getArray("TxStopPoint") ?? ["Authorized", "EVConnected"];
  }

  /** Canonical key `MeterValuesSampledData`; default `["Energy.Active.Import.Register"]`. */
  meterValuesSampledData(): string[] {
    return (
      this.getArray("MeterValuesSampledData") ?? [
        "Energy.Active.Import.Register",
      ]
    );
  }

  /** Canonical key `MeterValueSampleInterval` (seconds); default `60`, `0` =
   *  no periodic sample (1.6 errata 3.15, §4.7, #722). */
  meterValueSampleInterval(): number {
    return this.getInteger("MeterValueSampleInterval") ?? 60;
  }

  /** Canonical key `ClockAlignedDataInterval` (seconds); default `0` = no
   *  clock-aligned data (#454). */
  clockAlignedDataInterval(): number {
    return this.getInteger("ClockAlignedDataInterval") ?? 0;
  }

  /** Canonical key `MeterValuesAlignedData`; default `[]`, which sends no
   *  clock-aligned sample at all (#454). */
  meterValuesAlignedData(): string[] {
    return this.getArray("MeterValuesAlignedData") ?? [];
  }

  /** Core key `StopTxnSampledData` (2.x `SampledDataCtrlr.TxEndedMeasurands`);
   *  default `[]`: no sampled transaction-end data (#607). */
  stopTxnSampledData(): string[] {
    return this.getArray("StopTxnSampledData") ?? [];
  }

  /** Core key `StopTxnAlignedData` (2.x `AlignedDataCtrlr.TxEndedMeasurands`);
   *  default `[]` (#607). */
  stopTxnAlignedData(): string[] {
    return this.getArray("StopTxnAlignedData") ?? [];
  }

  /** 2.x key `TxStartedMeasurands`; default `[]` (#607). */
  txStartedMeasurands(): string[] {
    return this.getArray("TxStartedMeasurands") ?? [];
  }

  /** 2.x key `TxEndedInterval` (seconds); default `0` (#607). */
  txEndedInterval(): number {
    return this.getInteger("TxEndedInterval") ?? 0;
  }

  /** 2.x key `AlignedDataTxEndedInterval` (seconds); default `0` (#607). */
  alignedDataTxEndedInterval(): number {
    return this.getInteger("AlignedDataTxEndedInterval") ?? 0;
  }

  /** 2.x key `AlignedDataSendDuringIdle`; default `false` (#607). */
  alignedDataSendDuringIdle(): boolean {
    return this.getBoolean("AlignedDataSendDuringIdle") ?? false;
  }

  /** Canonical key `TransactionMessageAttempts`; default `3`. */
  transactionMessageAttempts(): number {
    return this.getInteger("TransactionMessageAttempts") ?? 3;
  }

  /** Canonical key `TransactionMessageRetryInterval` (seconds); default
   *  `60`. 2.x reads it as `OCPPCommCtrlr.MessageAttemptInterval`
   *  with instance `TransactionEvent` (#490). */
  transactionMessageRetryInterval(): number {
    return this.getInteger("TransactionMessageRetryInterval") ?? 60;
  }

  /** 2.x key `MessageTimeout` (seconds); default `30` (#529). 2.x reads it
   *  as `OCPPCommCtrlr.MessageTimeout` with instance `Default`. */
  messageTimeout(): number {
    return this.getInteger("MessageTimeout") ?? 30;
  }

  /** 2.x key `OfflineThreshold` (seconds); default `60` (#702). 2.x reads it
   *  as `OCPPCommCtrlr.OfflineThreshold` (B04.FR.01/02). */
  offlineThreshold(): number {
    return this.getInteger("OfflineThreshold") ?? 60;
  }

  /** 2.x simulator key `BootOnReconnect`; default `false` (#702): whether
   *  every connect, a reconnect after a connection loss included, sends a
   *  BootNotification (OCPP-J 2.0.1 §5.4 says SHOULD NOT). */
  bootOnReconnect(): boolean {
    return this.getBoolean("BootOnReconnect") ?? false;
  }

  /** 2.x key `OfflineQueueMaxEvents` (#554): most TransactionEvents the E11
   *  offline queue holds before it drops `Updated` ones (E11.FR.04/05);
   *  default `1000`, `0` = no limit. A simulator key: the spec has no
   *  variable for the size. */
  offlineQueueMaxEvents(): number {
    return this.getInteger("OfflineQueueMaxEvents") ?? 1000;
  }

  /** 2.x key `OfflineQueuingSeverity` (0-9); default `0` (#538). 2.x reads
   *  it as `MonitoringCtrlr.OfflineQueuingSeverity`. */
  offlineQueuingSeverity(): number {
    return this.getInteger("OfflineQueuingSeverity") ?? 0;
  }

  /** Canonical key `AuthorizeRemoteTxRequests`; default `false`. */
  authorizeRemoteTxRequests(): boolean {
    return this.getBoolean("AuthorizeRemoteTxRequests") ?? false;
  }

  /** Canonical key `StopTransactionOnInvalidId`; default `true`. §7.22:
   *  whether the CP stops an ongoing transaction when StartTransaction.conf
   *  carries a non-Accepted idTagInfo.status (issue #181). */
  stopTransactionOnInvalidId(): boolean {
    return this.getBoolean("StopTransactionOnInvalidId") ?? true;
  }

  /** Canonical key `MaxEnergyOnInvalidId` (2.x `TxCtrlr.MaxEnergyOnInvalidId`);
   *  default `0`. Wh still delivered after a non-Accepted id when
   *  `StopTransactionOnInvalidId` is false (E05.FR.03; 2.x only, 1.6 errata 3.17 is #736). */
  maxEnergyOnInvalidId(): number {
    return this.getInteger("MaxEnergyOnInvalidId") ?? 0;
  }

  /** Canonical key `StopTransactionOnEVSideDisconnect` (2.x
   *  `TxCtrlr.StopTxOnEVSideDisconnect`); default `true`. Whether an EV-side
   *  cable disconnect stops the running transaction (1.6 §4.10, 2.0.1 E09) or
   *  only suspends it as SuspendedEV (2.0.1 E10) (#488). */
  stopTransactionOnEVSideDisconnect(): boolean {
    return this.getBoolean("StopTransactionOnEVSideDisconnect") ?? true;
  }

  /** Custom key `AuthorizeBeforeLocalStart`; default `true`. Gates whether
   *  `ChargePoint.startTransaction` sends Authorize.req and awaits the
   *  result before a LOCAL (non-remote-start) transaction start
   *  (issue #181). */
  authorizeBeforeLocalStart(): boolean {
    return this.getBoolean("AuthorizeBeforeLocalStart") ?? true;
  }

  /** Canonical key `AuthorizationCacheEnabled`; default `false`. §9.1.2:
   *  whether the Authorization Cache is in use (issue #452). */
  authorizationCacheEnabled(): boolean {
    return this.getBoolean("AuthorizationCacheEnabled") ?? false;
  }

  /** Canonical key `LocalPreAuthorize`; default `false`. §9.1.13: online,
   *  start for a locally-authorized identifier without Authorize.req. */
  localPreAuthorize(): boolean {
    return this.getBoolean("LocalPreAuthorize") ?? false;
  }

  /** Canonical key `LocalAuthorizeOffline`; default `true`. §9.1.12:
   *  offline, start for a locally-authorized identifier. */
  localAuthorizeOffline(): boolean {
    return this.getBoolean("LocalAuthorizeOffline") ?? true;
  }

  /** Canonical key `AllowOfflineTxForUnknownId`; default `false`. §9.1.1 /
   *  §3.5.4: offline, start for an identifier neither the local list nor
   *  the cache knows. */
  allowOfflineTxForUnknownId(): boolean {
    return this.getBoolean("AllowOfflineTxForUnknownId") ?? false;
  }

  /** Custom key `AuthCacheLifeTime` (2.x `AuthCacheCtrlr.LifeTime`,
   *  C10.FR.08), in seconds; `null` when the key is absent (1.6) or 0,
   *  which both mean no lifetime. */
  authCacheLifeTimeSeconds(): number | null {
    const seconds = this.getInteger("AuthCacheLifeTime") ?? 0;
    return seconds > 0 ? seconds : null;
  }

  /** Custom key `SampledDataSignReadings`; default `false` (#315). */
  signReadings(): boolean {
    return this.getBoolean("SampledDataSignReadings") ?? false;
  }

  /** Custom key `SignedMeterDataMode`; default `valid` (#315). */
  signedMeterDataMode(): SignedMeterMode {
    const mode = this.getString("SignedMeterDataMode");
    return isSignedMeterMode(mode) ? mode : "valid";
  }

  /**
   * Publish a read-only key whose value the station makes at runtime, such as
   * `MeterPublicKey<connectorId>` once that connector's signing key exists
   * (#315). Not persisted: the value is only true for this process.
   */
  defineRuntimeKey(
    name: string,
    value: string,
    allowed?: readonly string[],
  ): void {
    const key: StringConfigurationKey = {
      name,
      required: false,
      readonly: true,
      type: "string",
      ...(allowed !== undefined && { allowed }),
    };
    this.defs.set(name, { key, value });
    this.change((v) => clearValues(v, name));
    this.runtimeKeys.add(name);
    this.emit(name, value);
  }

  /**
   * A read-only runtime string whose value is asked of `supplier` on every
   * read, such as `ClockCtrlr.DateTime` (#704). Listeners are not told: the
   * value changes with every read.
   */
  defineLiveKey(name: string, supplier: () => string): void {
    this.liveKeys.set(name, supplier);
    this.defineRuntimeKey(name, supplier());
  }

  private refreshLive(only?: string): void {
    for (const [name, supplier] of this.liveKeys) {
      if (only !== undefined && only !== name) continue;
      const entry = this.defs.get(name);
      if (entry) this.defs.set(name, { key: entry.key, value: supplier() });
    }
  }

  /**
   * The integer counterpart of {@link defineRuntimeKey}, such as an OCPP 2.x
   * `MonitoringCtrlr` value the station owns (#538): read-only, never
   * persisted, and redefining it fires the listeners like a change does.
   */
  defineRuntimeIntegerKey(
    name: string,
    value: number,
    bounds: { readonly min?: number; readonly max?: number } = {},
  ): void {
    const key: IntegerConfigurationKey = {
      name,
      required: false,
      readonly: true,
      type: "integer",
      ...(bounds.min !== undefined && { min: bounds.min }),
      ...(bounds.max !== undefined && { max: bounds.max }),
    };
    this.defs.set(name, { key, value });
    this.change((v) => clearValues(v, name));
    this.runtimeKeys.add(name);
    this.emit(name, value);
  }

  /**
   * Withdraw a runtime key, such as the per-EVSE values of a removed
   * connector (#538). Silent: nothing changed value, the variable is gone.
   * Returns false, touching nothing, for a configuration key.
   */
  removeRuntimeKey(name: string): boolean {
    if (!this.runtimeKeys.delete(name)) return false;
    this.change((v) => clearValues(v, name));
    return this.defs.delete(name);
  }

  /**
   * Whether `SupportedFeatureProfiles` lists `SmartCharging` (#594); true when
   * the key is absent.
   */
  smartChargingSupported(): boolean {
    const profiles = this.getArray("SupportedFeatureProfiles");
    return profiles === undefined || profiles.includes("SmartCharging");
  }

  /** Canonical key `LocalAuthListEnabled`; default `true`. */
  localAuthListEnabled(): boolean {
    return this.getBoolean("LocalAuthListEnabled") ?? true;
  }

  /** Canonical key `LocalAuthListMaxLength`; default `1000`. */
  localAuthListMaxLength(): number {
    return this.getInteger("LocalAuthListMaxLength") ?? 1000;
  }

  /** Canonical key `SendLocalListMaxLength`; default `100`. */
  sendLocalListMaxLength(): number {
    return this.getInteger("SendLocalListMaxLength") ?? 100;
  }

  /** Canonical key `ConnectionTimeOut`; default `60`. */
  connectionTimeOut(): number {
    return this.getInteger("ConnectionTimeOut") ?? 60;
  }

  /** Canonical key `WebSocketPingInterval` (seconds); default `0` = no ping. */
  webSocketPingInterval(): number {
    return this.getInteger("WebSocketPingInterval") ?? 0;
  }

  /** 2.x `OCPPCommCtrlr.RetryBackOffWaitMinimum` in seconds (#609, Part 4
   *  §5.4); the default is derived from the reconnect policy, 1 without one. */
  retryBackOffWaitMinimum(): number {
    return this.getInteger("RetryBackOffWaitMinimum") ?? 1;
  }

  /** 2.x `OCPPCommCtrlr.RetryBackOffRandomRange` in seconds (#609). */
  retryBackOffRandomRange(): number {
    return this.getInteger("RetryBackOffRandomRange") ?? 0;
  }

  /** 2.x `OCPPCommCtrlr.RetryBackOffRepeatTimes` (#609). */
  retryBackOffRepeatTimes(): number {
    return this.getInteger("RetryBackOffRepeatTimes") ?? 5;
  }

  /** Canonical key `CertificateStoreMaxLength`; default `10`. */
  certificateStoreMaxLength(): number {
    return this.getInteger("CertificateStoreMaxLength") ?? 10;
  }

  /** 2.x `SecurityCtrlr.MaxCertificateChainSize` (#537, A02.FR.16);
   *  default `10000`, the spec's maxLimit. */
  maxCertificateChainSize(): number {
    return this.getInteger("MaxCertificateChainSize") ?? 10000;
  }

  /** 2.x `SecurityCtrlr.CertSigningWaitMinimum` in seconds (#537,
   *  A02.FR.17); default `60`. */
  certSigningWaitMinimum(): number {
    return this.getInteger("CertSigningWaitMinimum") ?? 60;
  }

  /** 2.x `SecurityCtrlr.CertSigningRepeatTimes` (#537, A02.FR.19); default
   *  `3`. */
  certSigningRepeatTimes(): number {
    return this.getInteger("CertSigningRepeatTimes") ?? 3;
  }

  /** 2.x `SecurityCtrlr.AllowSecurityProfileDowngrade` (B09.FR.04); default
   *  `false`. */
  allowSecurityProfileDowngrade(): boolean {
    return this.getBoolean("AllowSecurityProfileDowngrade") ?? false;
  }

  /**
   * Sets a value the station itself keeps current, such as the ReadOnly
   * `CertificateEntries` count (#537). Unlike {@link applyChange} it
   * writes ReadOnly keys and persists nothing: the value is derived again
   * on every start. Listeners are told only when the value changes.
   * `false` for an unknown key or a value of the wrong type.
   */
  setRuntimeValue(name: string, value: ConfigurationValueType): boolean {
    const entry = this.entryOf(name);
    if (!entry || !isValueAssignable(entry.key, value)) return false;
    if (entry.value === value) return true;
    this.change((v) => setDerived(v, name, value));
    this.emit(name, value);
    return true;
  }

  /**
   * Installs a check of a ChangeConfiguration of `name` (#724: the A05 check
   * of `SecurityProfile`, the §7.2 format of `AuthorizationKey`):
   * `applyChange` answers `Rejected` and keeps the value when the guard
   * refuses it. The charge point installs the guards once its own initial
   * values are applied; `applyChange(..., { bypassGuard: true })` skips them.
   */
  setChangeGuard(name: string, guard: ChangeGuard | null): void {
    if (guard) this.changeGuards.set(name, guard);
    else this.changeGuards.delete(name);
  }

  /**
   * Apply a ChangeConfiguration.req: parses the string value into the key's
   * declared type, persists, fires listeners, and returns the spec-defined
   * status. Unknown keys → `NotSupported`. Readonly keys → `Rejected`.
   * Parse failures → `Rejected`.
   */
  applyChange(
    name: string,
    rawValue: string,
    options: { bypassGuard?: boolean; operator?: boolean } = {},
  ): ConfigurationChangeStatus {
    const entry = this.entryOf(name);
    if (!entry) return "NotSupported";
    // #922: the operator (control plane, scenario) may still write a key the
    // station made read-only for the CSMS through its access key; any other
    // read-only key stays read-only for everyone.
    if (
      entry.key.readonly &&
      !(options.operator && this.isOperatorWritable(name))
    ) {
      return "Rejected";
    }
    const intercept = this.changeInterceptors.get(name);
    if (intercept) return intercept(rawValue);

    const parsed = parseValue(entry.key, rawValue);
    if (parsed === PARSE_FAILED) return "Rejected";
    if (!isConfigurationValueValid(entry.key, parsed)) return "Rejected";
    const guard = this.changeGuards.get(name);
    if (guard && options.bypassGuard !== true && !guard(entry.value, parsed)) {
      return "Rejected";
    }

    this.change((v) => setActual(v, name, parsed));
    this.persistOverride(name, parsed);
    this.syncAccess();
    this.emit(name, parsed);

    if (name === "SecurityProfile" && this.changeGuards.has(name)) {
      return "Accepted";
    }
    return REBOOT_REQUIRED_KEYS.has(name) ? "RebootRequired" : "Accepted";
  }

  /** Apply the access keys (#922) to the entries they govern. */
  private syncAccess(): void {
    for (const [name, accessKey] of ACCESS_KEYS) {
      const entry = this.entryOf(name);
      if (!entry) continue;
      const readonly = this.getBoolean(accessKey) ?? false;
      if (entry.key.readonly === readonly) continue;
      const def = this.defs.get(name) as ConfigurationValue;
      this.defs.set(name, {
        key: { ...entry.key, readonly },
        value: def.value,
      } as ConfigurationValue);
    }
  }

  /** Subscribe to value changes. Returns an unsubscribe function. */
  onChange(listener: ConfigurationChangeListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  // ── persistence ─────────────────────────────────────────────────────────

  /** Put one stored override back, if its key is known and writable and the
   *  value still fits it. */
  applyStoredOverride(name: string, raw: string): void {
    const entry = this.entryOf(name);
    // Silently skip overrides for keys the current defaults don't know
    // about (e.g. obsolete keys from an older simulator version) and
    // readonly keys — both indicate operator error rather than a real
    // override.
    if (!entry || (entry.key.readonly && !ACCESS_KEY_NAMES.has(name))) return;
    // The active identity is the charge point's id, never an override (#924).
    if (name === CHARGE_POINT_IDENTITY_KEY) return;
    let value: unknown;
    try {
      value = JSON.parse(raw);
    } catch {
      return;
    }
    if (
      !isValueAssignable(entry.key, value) ||
      !isConfigurationValueValid(entry.key, value)
    ) {
      return;
    }
    this.change((v) => setActual(v, name, value));
  }

  /**
   * Declare a writable, persisted integer key the station owns beyond the
   * standard list, such as a vendor current limit (#608). `ChangeConfiguration`
   * answers `Accepted` for it (OCPP 1.6 §5.3: an unknown key is
   * `NotSupported`), and a value changed earlier is read back from the
   * database. Never shadows a key that already exists; returns whether the
   * key was declared.
   */
  defineWritableIntegerKey(
    name: string,
    value: number,
    bounds: { readonly min?: number; readonly max?: number } = {},
  ): boolean {
    const key: IntegerConfigurationKey = {
      name,
      required: false,
      readonly: false,
      type: "integer",
      ...(bounds.min !== undefined && { min: bounds.min }),
      ...(bounds.max !== undefined && { max: bounds.max }),
    };
    return this.defineKey({ key, value });
  }

  /**
   * Add `entry` with its stored override applied, when no key has its name:
   * a key that exists only on a station that enables a feature, such as the
   * 2.x TariffCostCtrlr keys. False, and nothing changed, when it exists.
   */
  defineKey(entry: ConfigurationValue): boolean {
    const name = entry.key.name;
    if (this.defs.has(name)) return false;
    this.defs.set(name, entry);
    try {
      const stored = this.store.override(name);
      if (stored !== null) this.applyStoredOverride(name, stored);
    } catch (err) {
      console.error("Failed to load config override:", err);
    }
    return true;
  }

  private persistOverride(name: string, value: ConfigurationValueType): void {
    this.storeOverride(name, JSON.stringify(value));
  }

  private emit(name: string, value: ConfigurationValueType): void {
    for (const listener of this.listeners) {
      try {
        listener(name, value);
      } catch (err) {
        console.error(`Configuration listener for '${name}' threw:`, err);
      }
    }
  }
}

export function isWriteOnlyConfigurationKey(
  key: ConfigurationKey | string,
): boolean {
  if (typeof key === "string") return key === "AuthorizationKey";
  return key.writeonly === true || key.name === "AuthorizationKey";
}

export function redactConfigurationValue(
  entry: ConfigurationValue,
): ConfigurationValue {
  if (!isWriteOnlyConfigurationKey(entry.key)) return entry;
  return {
    key: entry.key,
    value: "",
  } as ConfigurationValue;
}

// Re-export commonly-used types so importers don't need two import sites.
// `ConfigurationKeys` is a runtime object so it goes through `export`; the
// rest are pure type aliases so they need `export type` under
// isolatedModules.
export { ConfigurationKeys };
export type {
  ConfigurationKey,
  ArrayConfigurationKey,
  BooleanConfigurationKey,
  IntegerConfigurationKey,
  StringConfigurationKey,
  ConfigurationKeyType,
  ConfigurationValue,
  ConfigurationValueType,
  IntegerConfigurationValue,
  StringConfigurationValue,
  BooleanConfigurationValue,
  ArrayConfigurationValue,
};
