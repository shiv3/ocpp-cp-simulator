---
title: Device Model registry
type: entity
summary: The typed registry of the OCPP 2.x components and variables a simulated station has — mutability, data type, values list, limits, default, persistence — that GetVariables, SetVariables, variable monitoring and GetBaseReport resolve through.
sources:
  - packages/core/src/cp/domain/device-model/DeviceModelRegistry.ts
  - packages/core/src/cp/infrastructure/transport/v201/deviceModelMap.ts
  - packages/core/src/cp/domain/charge-point/ConfigurationStore.ts
  - packages/core/src/cp/infrastructure/transport/v201/baseReportV201.ts
  - packages/core/src/cp/infrastructure/transport/v201/reportParts.ts
  - packages/core/src/cp/domain/device-model/deviceDataCtrlrKeys.ts
  - packages/core/src/cp/infrastructure/transport/v201/setVariablesV201.ts
  - packages/core/src/cp/infrastructure/transport/v201/getVariablesV201.ts
  - packages/core/src/cp/infrastructure/transport/v201/variableStatusInfo.ts
  - packages/core/src/cp/infrastructure/transport/v201/variablesRequestLimits.ts
  - packages/core/src/cp/domain/security/networkProfiles.ts
  - "issue #604"
  - "issue #606"
  - "issue #569"
  - "issue #605"
  - packages/core/src/cp/domain/device-model/variablesCommAndMetering.ts
  - packages/core/src/cp/domain/device-model/variablesAuthAndTransaction.ts
  - packages/core/src/cp/domain/device-model/variablesRequiredAndMonitoring.ts
  - packages/core/src/cp/domain/device-model/variablesSecurityAndEvse.ts
  - packages/core/src/cp/domain/device-model/deviceModelVariableHelpers.ts
related:
  - ../concepts/tariff-and-cost.md
  - ../concepts/variable-monitoring.md
  - ../concepts/local-authorization.md
  - default-behaviors.md
  - ../sources/github-issues.md
updated: 2026-12-26
---

# Device Model registry

The registry is the one place that says which OCPP 2.0.1 / 2.1 components and
variables the simulator has and what each is (#604, part of the #569 remote
configuration epic). It is data plus lookups, in
[`DeviceModelRegistry.ts`](../../packages/core/src/cp/domain/device-model/DeviceModelRegistry.ts);
`DEVICE_MODEL` is the instance the handlers use. Its variable table is the
concatenation, in order, of four data files beside it (`variablesCommAndMetering.ts`,
`variablesAuthAndTransaction.ts`, `variablesRequiredAndMonitoring.ts`,
`variablesSecurityAndEvse.ts`), built with the `persistent` / `runtime` helpers of
`deviceModelVariableHelpers.ts` (#877). The values stay in the
`ConfigurationStore`: a variable shared with a 1.6 key reads and writes the
same store entry as `GetConfiguration` / `ChangeConfiguration`, so there is
one value, one validation and one persistence path.

## Who uses it

| Consumer                         | Uses                                                                                                                                                                                                                                                  |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GetVariables` / `SetVariables`  | `resolveDeviceModelVariable` ([`deviceModelMap.ts`](../../packages/core/src/cp/infrastructure/transport/v201/deviceModelMap.ts)) → store key; unknown names answer `UnknownComponent` / `UnknownVariable`                                             |
| `SetVariableMonitoring`          | the same resolution, so monitors keep working on every registered variable ([Variable monitoring](../concepts/variable-monitoring.md#the-device-model-behind-a-monitor))                                                                              |
| `GetBaseReport` / `NotifyReport` | mutability, `dataType`, `valuesList`, `minLimit` / `maxLimit` and `unit` of each reported variable come from the entry; only variables the store has a value for are listed                                                                           |
| `cp.config_keys.get` / `.set`    | `byValueKey` → component, variable, instance and mutability of each listed key; a store key without an entry is neither listed nor writable, a `ReadOnly` one is refused ([Control plane](../concepts/control-plane.md#configuration-keys-612), #612) |
| `ChargePoint`                    | publishes the registry's constants as read-only runtime keys at start (2.x only)                                                                                                                                                                      |

## Entry fields

| Field                                          | Meaning                                                                                                                                              |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `component`, `variable`, `instance`            | The Device Model name. An instanced variable is only found with its instance.                                                                        |
| `valueKey`                                     | The `ConfigurationStore` key. For `EVSE` / `Connector` variables, the prefix of the per-EVSE key.                                                    |
| `sharedWith16`                                 | `valueKey` is also a 1.6 configuration key.                                                                                                          |
| `mutability`                                   | `ReadOnly`, `ReadWrite` or `WriteOnly`.                                                                                                              |
| `dataType`, `valuesList`, `min`, `max`, `unit` | What the variable holds and what `SetVariables` accepts; reported in `variableCharacteristics`.                                                      |
| `default`                                      | The value of a fresh station (also what a constant publishes).                                                                                       |
| `persistence`                                  | `Persistent`: a configuration key, saved to the state database when one is configured. `Volatile`: made at runtime, never stored, always `ReadOnly`. |
| `effect`                                       | Required for a writable variable: the simulated behavior that follows from changing it.                                                              |
| `constant`                                     | A fixed value the station publishes because nothing else defines it.                                                                                 |
| `ocpp21Only`                                   | New in, or newly required by, OCPP 2.1: a 2.0.1 station does not have it (`UnknownVariable`, not reported).                                          |

## Seeded keys

A station whose `chargerCapabilities.configuration` seeds the store
([Seeded configuration](../concepts/charger-presets.md#seeded-configuration))
answers `SetVariables` by the seeded rules: a seeded `readonly` key is
`ReadOnly` (`effectiveMutability`) and a write to it answers
`attributeStatus: "Rejected"` with `reasonCode: "ReadOnly"`, a seeded range or allowed list answers
`Rejected` / `InvalidValue`, and a key reported as unsupported is
`UnknownVariable` for `GetVariables`, `SetVariables` and monitors. The seed
never widens the registry: a `ReadOnly` entry stays `ReadOnly`.

## The #569 rule

A variable without simulated behavior is `ReadOnly` or not registered; it is
never writable ("configuration acceptance implies implemented behavior").
`createDeviceModelRegistry` enforces it structurally: a writable entry without
`effect`, a writable `Volatile` entry, a duplicate id or `valueKey`, an
unknown component, bounds on a non-numeric type, and a default outside its
bounds or `valuesList` all throw when the registry is built, and a test pins
every entry to the `ConfigurationStore` definition it maps onto (read-only
flag, type, bounds, allowed values, default, 1.6 sharing).

`TxCtrlr.TxStartPoint` and `TxStopPoint` are `ReadWrite` MemberLists (#697;
they were `ReadOnly` constants until the transaction timing followed them, #604).
Only the member sets the simulator implements are accepted, through the
registry's `allowedLists`: `TxStartPoint` `Authorized` (default),
`EVConnected` or both; `TxStopPoint` `Authorized,EVConnected` (default) or
`EVConnected`. Any other set (for example `PowerPathClosed`, `EnergyTransfer`,
or `Authorized` alone) is `Rejected` / `InvalidValue` and changes nothing
(#569). How each set times the TransactionEvents is in
[charging sessions](../concepts/charging-sessions.md#transaction-start-and-stop-points-697).

`OCPPCommCtrlr.ResetRetries` is `ReadWrite` on 1.6 and 2.x (OCPP 2.0.1 Part 2
§2.1.14, 2.1 Edition 2 §2.1.15; #914). The simulated reset never fails, so the
value is stored and reported but nothing retries. A value stored while the key
was briefly read-only on 2.x (#569) is applied again on restart.

OCPP 1.6 keys that have no 2.x variable, or whose behaviour the simulator
cannot have:

- `MinimumStatusDuration` (§9.1.20, default 0) holds each connector (and
  connector 0) status change until it has been stable that long; a shorter
  status is not reported (§4.9 "MAY omit"), nor a change back to the status
  last reported. A TriggerMessage answer is sent at once. 1.6 only.
- `BlinkRepeat` and `LightIntensity` (§9.1.4, §9.1.11, optional) are not
  supported: the simulated station has no lighting. GetConfiguration lists
  them in `unknownKey` (§5.8) and ChangeConfiguration answers `NotSupported`
  (§5.3).
- `UnlockConnectorOnEVSideDisconnect` (§9.1.33, required, RW) is stored and
  reported; the simulated connector has no cable lock, so `false` cannot be
  observed. On 2.x the variable is ReadOnly for that reason.
- `GetConfigurationMaxKeys` (§9.1.9, 50) is reported only: a longer
  GetConfiguration.req is answered whole, because §5.8 does not say what a
  station does with more keys.
- `CertificateSignedMaxChainSize` (security whitepaper) is reported only, see
  [security profiles](../concepts/security-profiles.md#security-extension-messages-and-keys).

`AuthCtrlr.AuthorizeRemoteStart` (1.6 `AuthorizeRemoteTxRequests`) is
`ReadWrite` on both versions (#921): OCPP 1.6 §9.1.3 and 2.0.1 Part 2 §2.3.4
leave the mutability to the station, and both values are implemented — a
remote start authorized like a local one, or started at once (see
[default behaviors](default-behaviors.md)). A CSMS, a scenario or the
operator's `set_config_key` can turn it on; it persists like any writable key.
The custom key `AuthorizeRemoteTxRequestsReadOnly` (default `false`, #922)
makes it `ReadOnly` for this station: the registry stays static, and the
store's per-station flag lowers the reported and enforced mutability
(`effectiveMutability`) in `SetVariables`, `GetBaseReport` and the operator's
key list. The operator can still write the value, and the custom key itself
(read-only for the CSMS, not a Device Model variable) through `set_config_key`. See
[local authorization](../concepts/local-authorization.md).

A `MemberList` variable, like an `OptionList` one, carries a `valuesList`
(mandatory in `VariableCharacteristicsType` for `OptionList`, `MemberList` and
`SequenceList`); the registry refuses one without it and refuses it on any other
type. The measurand variables list the measurands `MeterValueBuilder` models
that are in the 2.x `MeasurandEnumType` (not `Temperature` or `RPM`, 1.6
measurands); the store does not enforce the list. `SetVariables` first checks a
measurand list against the station version's `MeasurandEnumType` and answers
`Rejected` / `InvalidValue` naming the unknown members (B05.FR.07, #714).

## Components

`OCPPCommCtrlr`, `TxCtrlr`, `SampledDataCtrlr`, `AlignedDataCtrlr`, `DeviceDataCtrlr`,
`LocalAuthListCtrlr`, `AuthCtrlr`, `AuthCacheCtrlr`, `ReservationCtrlr`, `MonitoringCtrlr`,
`ChargingStation`, `SecurityCtrlr`, `DisplayMessageCtrlr` ([display messages](../concepts/display-messages.md)), `SimulatorCtrlr` (read-only scenario read model on a station with a scenario runtime, #927), and the EVSE-scoped `EVSE` and `Connector`
(which need `component.evse`). `ClockCtrlr` publishes `DateTime` and `TimeSource` (#704). `ISO15118Ctrlr` exists with no variable yet: a request for
one of its variables answers `UnknownVariable`, not `UnknownComponent`.
`SmartChargingCtrlr`, `ReservationCtrlr`, `TariffCostCtrlr` and `DisplayMessageCtrlr`
report which optional block the station supports (Part 2 §2.8-§2.12, K05.FR.04), read-only and
only with values the station really has: `Available` / `Enabled` of smart charging and
reservations are `true` unless the capability profile (#618) disables `SetChargingProfile` /
`ReserveNow`; `RateUnit` is `A,W` and `PeriodsPerSchedule` the schema's 1024; display messages are only on a
station with `chargerCapabilities.displayMessages`, with their own variables (see [display
messages](../concepts/display-messages.md)); `DisplayMessageCtrlr.Available` is false otherwise.
`TariffCostCtrlr` reports `Available[Tariff]` and `Available[Cost]` as `false` (`CostUpdated`
only acknowledged) unless the station has `chargerCapabilities.tariffCost`; its other variables
exist only then ([Tariff and cost](../concepts/tariff-and-cost.md#tariffcostctrlr)), and on any
other station they answer `UnknownVariable` as before. `Entries[ChargingProfiles]` counts the profiles installed now (station and
EVSEs), read live. Not registered: `ProfileStackLevel` (the 2.x path enforces no stack-level
limit) and the writable switches and fallback texts (#569).

## Variables

| Variable                                                   | Store key                                 | Mutability | Data type  | Limits                                                                                | Default                                            | Persistence |
| ---------------------------------------------------------- | ----------------------------------------- | ---------- | ---------- | ------------------------------------------------------------------------------------- | -------------------------------------------------- | ----------- |
| `OCPPCommCtrlr.HeartbeatInterval`                          | `HeartbeatInterval` (1.6)                 | ReadWrite  | integer    | write min 1 (not reported, #1424), unit s                                             | 300                                                | Persistent  |
| `OCPPCommCtrlr.WebSocketPingInterval`                      | `WebSocketPingInterval` (1.6)             | ReadWrite  | integer    | min 0, max 2147483, unit s                                                            | 0                                                  | Persistent  |
| `OCPPCommCtrlr.ResetRetries`                               | `ResetRetries` (1.6)                      | ReadWrite  | integer    | –                                                                                     | 1                                                  | Persistent  |
| `OCPPCommCtrlr.MessageAttempts[TransactionEvent]`          | `TransactionMessageAttempts` (1.6)        | ReadWrite  | integer    | –                                                                                     | 3                                                  | Persistent  |
| `OCPPCommCtrlr.MessageAttemptInterval[TransactionEvent]`   | `TransactionMessageRetryInterval` (1.6)   | ReadWrite  | integer    | unit s                                                                                | 60                                                 | Persistent  |
| `OCPPCommCtrlr.MessageTimeout[Default]`                    | `MessageTimeout`                          | ReadOnly   | integer    | min 1, unit s                                                                         | 30                                                 | Persistent  |
| `OCPPCommCtrlr.OfflineThreshold`                           | `OfflineThreshold`                        | ReadWrite  | integer    | min 0, unit s                                                                         | 60                                                 | Persistent  |
| `OCPPCommCtrlr.RetryBackOffWaitMinimum`                    | `RetryBackOffWaitMinimum`                 | ReadWrite  | integer    | min 1, max 2147483, unit s                                                            | 1                                                  | Persistent  |
| `OCPPCommCtrlr.RetryBackOffRandomRange`                    | `RetryBackOffRandomRange`                 | ReadWrite  | integer    | min 0, max 2147483, unit s                                                            | 0                                                  | Persistent  |
| `OCPPCommCtrlr.RetryBackOffRepeatTimes`                    | `RetryBackOffRepeatTimes`                 | ReadWrite  | integer    | min 0, max 30                                                                         | 5                                                  | Persistent  |
| `DeviceDataCtrlr.ItemsPerMessage[GetReport]`               | `ItemsPerMessageGetReport`                | ReadOnly   | integer    | min 1                                                                                 | 100                                                | Volatile    |
| `DeviceDataCtrlr.BytesPerMessage[GetReport]`               | `BytesPerMessageGetReport`                | ReadOnly   | integer    | min 1                                                                                 | 65536                                              | Volatile    |
| `TxCtrlr.EVConnectionTimeOut`                              | `ConnectionTimeOut` (1.6)                 | ReadWrite  | integer    | unit s                                                                                | 60                                                 | Persistent  |
| `SampledDataCtrlr.TxUpdatedInterval`                       | `MeterValueSampleInterval` (1.6)          | ReadWrite  | integer    | unit s                                                                                | 60                                                 | Persistent  |
| `SampledDataCtrlr.TxUpdatedMeasurands`                     | `MeterValuesSampledData` (1.6)            | ReadWrite  | MemberList | the measurands of `MeterValueBuilder`                                                 | Energy.Active.Import.Register,Power.Active.Import  | Persistent  |
| `SampledDataCtrlr.SignReadings`                            | `SampledDataSignReadings` (1.6)           | ReadWrite  | boolean    | –                                                                                     | false                                              | Persistent  |
| `SampledDataCtrlr.TxStartedMeasurands`                     | `TxStartedMeasurands`                     | ReadWrite  | MemberList | the measurands of `MeterValueBuilder`                                                 | (empty)                                            | Persistent  |
| `SampledDataCtrlr.TxEndedMeasurands`                       | `StopTxnSampledData` (1.6)                | ReadWrite  | MemberList | the measurands of `MeterValueBuilder`                                                 | Energy.Active.Import.Register                      | Persistent  |
| `SampledDataCtrlr.TxEndedInterval`                         | `TxEndedInterval`                         | ReadWrite  | integer    | min 0, max 2147483, unit s                                                            | 0                                                  | Persistent  |
| `AlignedDataCtrlr.Interval`                                | `ClockAlignedDataInterval` (1.6)          | ReadWrite  | integer    | min 0, max 86400, unit s                                                              | 0                                                  | Persistent  |
| `AlignedDataCtrlr.Measurands`                              | `MeterValuesAlignedData` (1.6)            | ReadWrite  | MemberList | the measurands of `MeterValueBuilder`                                                 | (empty)                                            | Persistent  |
| `AlignedDataCtrlr.TxEndedMeasurands`                       | `StopTxnAlignedData` (1.6)                | ReadWrite  | MemberList | the measurands of `MeterValueBuilder`                                                 | (empty)                                            | Persistent  |
| `AlignedDataCtrlr.TxEndedInterval`                         | `AlignedDataTxEndedInterval`              | ReadWrite  | integer    | min 0, max 2147483, unit s                                                            | 0                                                  | Persistent  |
| `AlignedDataCtrlr.SendDuringIdle`                          | `AlignedDataSendDuringIdle`               | ReadWrite  | boolean    | –                                                                                     | false                                              | Persistent  |
| `LocalAuthListCtrlr.Enabled`                               | `LocalAuthListEnabled` (1.6)              | ReadWrite  | boolean    | –                                                                                     | true                                               | Persistent  |
| `LocalAuthListCtrlr.ItemsPerMessage`                       | `SendLocalListMaxLength` (1.6)            | ReadOnly   | integer    | –                                                                                     | 100                                                | Persistent  |
| `LocalAuthListCtrlr.SupportsExpiryDateTime`                | `LocalAuthListSupportsExpiryDateTime`     | ReadOnly   | boolean    | expired list entries do not authorize                                                 | true                                               | Volatile    |
| `AuthCtrlr.AuthorizeRemoteStart`                           | `AuthorizeRemoteTxRequests` (1.6)         | ReadWrite  | boolean    | –                                                                                     | false                                              | Persistent  |
| `AuthCtrlr.LocalPreAuthorize`                              | `LocalPreAuthorize` (1.6)                 | ReadWrite  | boolean    | –                                                                                     | false                                              | Persistent  |
| `AuthCtrlr.LocalAuthorizeOffline`                          | `LocalAuthorizeOffline` (1.6)             | ReadWrite  | boolean    | –                                                                                     | true                                               | Persistent  |
| `AuthCtrlr.OfflineTxForUnknownIdEnabled`                   | `AllowOfflineTxForUnknownId` (1.6)        | ReadWrite  | boolean    | –                                                                                     | false                                              | Persistent  |
| `AuthCtrlr.MasterPassGroupId`                              | `MasterPassGroupId`                       | ReadWrite  | string     | –                                                                                     | (empty)                                            | Persistent  |
| `AuthCacheCtrlr.Enabled`                                   | `AuthorizationCacheEnabled` (1.6)         | ReadWrite  | boolean    | –                                                                                     | false                                              | Persistent  |
| `AuthCacheCtrlr.LifeTime`                                  | `AuthCacheLifeTime`                       | ReadWrite  | integer    | min 0, unit s                                                                         | 0                                                  | Persistent  |
| `TxCtrlr.StopTxOnInvalidId`                                | `StopTransactionOnInvalidId` (1.6)        | ReadWrite  | boolean    | –                                                                                     | true                                               | Persistent  |
| `TxCtrlr.MaxEnergyOnInvalidId`                             | `MaxEnergyOnInvalidId` (1.6)              | ReadWrite  | integer    | unit Wh                                                                               | 0                                                  | Persistent  |
| `ReservationCtrlr.NonEvseSpecific`                         | `ReserveConnectorZeroSupported` (1.6)     | ReadOnly   | boolean    | –                                                                                     | false                                              | Persistent  |
| `TxCtrlr.StopTxOnEVSideDisconnect`                         | `StopTransactionOnEVSideDisconnect` (1.6) | ReadWrite  | boolean    | –                                                                                     | true                                               | Persistent  |
| `TxCtrlr.TxStartPoint`                                     | `TxStartPoint`                            | ReadWrite  | MemberList | Authorized, EVConnected (sets: A, E, A+E)                                             | Authorized                                         | Persistent  |
| `TxCtrlr.TxStopPoint`                                      | `TxStopPoint`                             | ReadWrite  | MemberList | Authorized, EVConnected (sets: A+E, E)                                                | Authorized,EVConnected                             | Persistent  |
| `DeviceDataCtrlr.ItemsPerMessage[GetVariables]`            | `ItemsPerMessageGetVariables`             | ReadOnly   | integer    | –                                                                                     | 100                                                | Volatile    |
| `DeviceDataCtrlr.BytesPerMessage[GetVariables]`            | `BytesPerMessageGetVariables`             | ReadOnly   | integer    | –                                                                                     | 65536                                              | Volatile    |
| `DeviceDataCtrlr.ItemsPerMessage[SetVariables]`            | `ItemsPerMessageSetVariables`             | ReadOnly   | integer    | –                                                                                     | 100                                                | Volatile    |
| `DeviceDataCtrlr.BytesPerMessage[SetVariables]`            | `BytesPerMessageSetVariables`             | ReadOnly   | integer    | –                                                                                     | 65536                                              | Volatile    |
| `DeviceDataCtrlr.ConfigurationValueSize`                   | `ConfigurationValueSize`                  | ReadOnly   | integer    | min 1, max 1000                                                                       | 1000                                               | Volatile    |
| `DeviceDataCtrlr.ReportingValueSize`                       | `ReportingValueSize`                      | ReadOnly   | integer    | min 1, max 2500                                                                       | 2500                                               | Volatile    |
| `MonitoringCtrlr.ItemsPerMessage[SetVariableMonitoring]`   | `ItemsPerMessageSetVariableMonitoring`    | ReadOnly   | integer    | –                                                                                     | 100                                                | Volatile    |
| `MonitoringCtrlr.BytesPerMessage[SetVariableMonitoring]`   | `BytesPerMessageSetVariableMonitoring`    | ReadOnly   | integer    | –                                                                                     | 65536                                              | Volatile    |
| `MonitoringCtrlr.ItemsPerMessage[ClearVariableMonitoring]` | `ItemsPerMessageClearVariableMonitoring`  | ReadOnly   | integer    | –                                                                                     | 100                                                | Volatile    |
| `MonitoringCtrlr.BytesPerMessage[ClearVariableMonitoring]` | `BytesPerMessageClearVariableMonitoring`  | ReadOnly   | integer    | –                                                                                     | 65536                                              | Volatile    |
| `MonitoringCtrlr.ActiveMonitoringLevel`                    | `ActiveMonitoringLevel`                   | ReadOnly   | integer    | min 0, max 9                                                                          | runtime                                            | Volatile    |
| `MonitoringCtrlr.ActiveMonitoringBase`                     | `ActiveMonitoringBase`                    | ReadOnly   | OptionList | one of All/FactoryDefault/HardWiredOnly                                               | runtime                                            | Volatile    |
| `MonitoringCtrlr.OfflineQueuingSeverity`                   | `OfflineQueuingSeverity`                  | ReadWrite  | integer    | min 0, max 9                                                                          | 0                                                  | Persistent  |
| `ChargingStation.AvailabilityState`                        | `ChargingStationAvailabilityState`        | ReadOnly   | OptionList | one of Available/Occupied/Reserved/Unavailable/Faulted                                | runtime                                            | Volatile    |
| `SecurityCtrlr.CertificateEntries`                         | `CertificateEntries`                      | ReadOnly   | integer    | min 0                                                                                 | 0                                                  | Persistent  |
| `SecurityCtrlr.MaxCertificateChainSize`                    | `MaxCertificateChainSize`                 | ReadOnly   | integer    | min 1, max 10000                                                                      | 10000                                              | Persistent  |
| `SecurityCtrlr.CertSigningWaitMinimum`                     | `CertSigningWaitMinimum`                  | ReadWrite  | integer    | min 1, unit s                                                                         | 60                                                 | Persistent  |
| `SecurityCtrlr.CertSigningRepeatTimes`                     | `CertSigningRepeatTimes`                  | ReadWrite  | integer    | min 0                                                                                 | 3                                                  | Persistent  |
| `SecurityCtrlr.Identity`                                   | `ChargePointIdentity`                     | ReadWrite  | string     | 1-48 URL-safe characters                                                              | the active identity                                | Persistent  |
| `SecurityCtrlr.AllowSecurityProfileDowngrade`              | `AllowSecurityProfileDowngrade`           | ReadWrite  | boolean    | –                                                                                     | false                                              | Persistent  |
| `SecurityCtrlr.SecurityProfile`                            | `SecurityProfile`                         | ReadOnly   | integer    | min 0, max 3                                                                          | 0                                                  | Persistent  |
| `SecurityCtrlr.OrganizationName`                           | `CpoName`                                 | ReadWrite  | string     | –                                                                                     | empty                                              | Persistent  |
| `SecurityCtrlr.BasicAuthPassword`                          | `AuthorizationKey`                        | WriteOnly  | string     | –                                                                                     | empty                                              | Persistent  |
| `OCPPCommCtrlr.FileTransferProtocols`                      | `FileTransferProtocols`                   | ReadOnly   | MemberList | HTTP, HTTPS                                                                           | HTTP,HTTPS                                         | Volatile    |
| `OCPPCommCtrlr.UnlockOnEVSideDisconnect`                   | `UnlockConnectorOnEVSideDisconnect`       | ReadOnly   | boolean    | –                                                                                     | true                                               | Persistent  |
| `ClockCtrlr.DateTime`                                      | `ClockDateTime`                           | ReadOnly   | dateTime   | read live from the station clock (ISO 8601)                                           | runtime                                            | Volatile    |
| `ClockCtrlr.TimeSource`                                    | `ClockTimeSource`                         | ReadOnly   | OptionList | Heartbeat                                                                             | Heartbeat                                          | Volatile    |
| `LocalAuthListCtrlr.Entries`                               | `LocalAuthListEntries`                    | ReadOnly   | integer    | min 0, max `LocalAuthListMaxLength`; list entries                                     | 0                                                  | Volatile    |
| `LocalAuthListCtrlr.Available`                             | `LocalAuthListAvailable`                  | ReadOnly   | boolean    | –                                                                                     | true                                               | Volatile    |
| `LocalAuthListCtrlr.BytesPerMessage`                       | `BytesPerMessageSendLocalList`            | ReadOnly   | integer    | min 1; a bigger SendLocalList is `Failed`                                             | 65536                                              | Volatile    |
| `EVSE.Power`                                               | `EVSEPower`                               | ReadOnly   | decimal    | unit W                                                                                | runtime                                            | Volatile    |
| `EVSE.AvailabilityState`                                   | `EVSEAvailabilityState`                   | ReadOnly   | OptionList | one of Available/Occupied/Reserved/Unavailable/Faulted                                | runtime                                            | Volatile    |
| `EVSE.AllowReset`                                          | `EVSEAllowReset`                          | ReadOnly   | boolean    | Reset with `evseId` resets that EVSE (B11.FR.10)                                      | true                                               | Volatile    |
| `Connector.AvailabilityState`                              | `ConnectorAvailabilityState`              | ReadOnly   | OptionList | one of Available/Occupied/Reserved/Unavailable/Faulted                                | runtime                                            | Volatile    |
| `AuthCtrlr.SupportedIdTokenTypes` (2.1 only)               | `AuthSupportedIdTokenTypes`               | ReadOnly   | MemberList | the 11 IdTokenEnumStringType values of 2.1                                            | all 11                                             | Volatile    |
| `SmartChargingCtrlr.Available`                             | `SmartChargingCtrlrAvailable`             | ReadOnly   | boolean    | –; false when SetChargingProfile is disabled (#618)                                   | true                                               | Volatile    |
| `SmartChargingCtrlr.Enabled`                               | `SmartChargingCtrlrEnabled`               | ReadOnly   | boolean    | –; as `Available`                                                                     | true                                               | Volatile    |
| `SmartChargingCtrlr.RateUnit`                              | `SmartChargingCtrlrRateUnit`              | ReadOnly   | MemberList | A, W                                                                                  | A,W (constant)                                     | Volatile    |
| `SmartChargingCtrlr.PeriodsPerSchedule`                    | `SmartChargingCtrlrPeriodsPerSchedule`    | ReadOnly   | integer    | min 1, max 1024 (schema)                                                              | 1024 (constant)                                    | Volatile    |
| `SmartChargingCtrlr.Entries[ChargingProfiles]`             | `ChargingProfileEntries`                  | ReadOnly   | integer    | min 0; installed profiles, read live                                                  | runtime                                            | Volatile    |
| `SmartChargingCtrlr.ExternalControlSignalsEnabled`         | `ExternalControlSignalsEnabled`           | ReadWrite  | boolean    | only with `chargerCapabilities.externalLimits`                                        | false                                              | Persistent  |
| `SmartChargingCtrlr.NotifyChargingLimitWithSchedules`      | `NotifyChargingLimitWithSchedules`        | ReadWrite  | boolean    | only with `chargerCapabilities.externalLimits`                                        | false                                              | Persistent  |
| `SmartChargingCtrlr.LimitChangeSignificance`               | `LimitChangeSignificance`                 | ReadWrite  | decimal    | min 0 (percent; kept in a string key); only with `chargerCapabilities.externalLimits` | 0                                                  | Persistent  |
| `ReservationCtrlr.Available`                               | `ReservationCtrlrAvailable`               | ReadOnly   | boolean    | –; false when ReserveNow is disabled (#618)                                           | true                                               | Volatile    |
| `ReservationCtrlr.Enabled`                                 | `ReservationCtrlrEnabled`                 | ReadOnly   | boolean    | –; as `Available`                                                                     | true                                               | Volatile    |
| `TariffCostCtrlr.Available[Tariff]`                        | `TariffCostCtrlrAvailableTariff`          | ReadOnly   | boolean    | –                                                                                     | false (constant)                                   | Volatile    |
| `TariffCostCtrlr.Available[Cost]`                          | `TariffCostCtrlrAvailableCost`            | ReadOnly   | boolean    | –                                                                                     | false (constant)                                   | Volatile    |
| `DisplayMessageCtrlr.Available`                            | `DisplayMessageCtrlrAvailable`            | ReadOnly   | boolean    | –                                                                                     | false unless `chargerCapabilities.displayMessages` | Volatile    |
| `DisplayMessageCtrlr.Enabled`                              | `DisplayMessageEnabled`                   | ReadWrite  | boolean    | –; false: SetDisplayMessage `Rejected`                                                | true                                               | Persistent  |
| `DisplayMessageCtrlr.DisplayMessages`                      | `DisplayMessages`                         | ReadOnly   | integer    | min 0, max 10 (maxLimit); messages stored                                             | 0                                                  | Volatile    |
| `DisplayMessageCtrlr.SupportedFormats`                     | `DisplayMessageSupportedFormats`          | ReadOnly   | MemberList | ASCII/HTML/URI/UTF8 (2.1: and QRCODE)                                                 | all of the version                                 | Persistent  |
| `DisplayMessageCtrlr.SupportedPriorities`                  | `DisplayMessageSupportedPriorities`       | ReadOnly   | MemberList | AlwaysFront/InFront/NormalCycle                                                       | all three                                          | Persistent  |

### Required variables (#704)

Part 2 §2 marks these "Required yes"; all are registered. A variable with no
simulated behavior is ReadOnly (#569 rule), even where the 1.6 key it shares is
writable: `SecurityProfile` (a 2.x upgrade would need the A05 reconnect, which
only the 1.6 `ChangeConfiguration` path drives) and `UnlockOnEVSideDisconnect`
(the simulated connector has no lock). `OrganizationName` is ReadWrite as
§2.2.3 has it: the next `SignCertificateRequest` CSR names it as organization
(`O=`). `TimeSource` stays ReadOnly although §2.1.30 makes it ReadWrite: the
only source the simulator has is `Heartbeat`, so a write would change nothing. `OfflineThreshold` was registered by #702.
`FileTransferProtocols` is `HTTP,HTTPS` (the transfer is simulated; no protocol
is actually spoken); `TimeSource` is `Heartbeat` (the clock follows the CSMS).
`BasicAuthPassword` is the 1.6 `AuthorizationKey` (A01.FR.01/02): a
`SetVariables` stores it and the next connection sends it as-is in the Basic
`Authorization` header (on 2.x there is no hex form: 32-40 hex characters are a
literal password, unlike the 1.6 key). At profiles 1 and 2 the change guard
accepts 16-40 printable ASCII characters on 2.x (the 1.6 key keeps 16-20
characters or 32-40 hex digits). The characteristics report `maxLimit` 40 and
`supportsMonitoring` false, and `SetVariableMonitoring` on it answers
`UnsupportedMonitorType` (a monitor could leak the value through `NotifyEvent`
`actualValue`). GetVariables answers
`Rejected` (B06.FR.09), the reports omit its value (B07.FR.03), and the
station log line of a `SetVariables` shows `[REDACTED]` instead of the value
(A01.FR.12). The Security-log event of A01.FR.11 stays the gap tracked in #839.
`AuthCtrlr.SupportedIdTokenTypes` is Required on 2.1 only (2.1 Part 2 §2.3.9;
2.0.1 does not define it). It lists every standardized `IdTokenEnumStringType`
value (`Central`, `DirectPayment`, `eMAID`, `EVCCID`, `ISO14443`, `ISO15693`,
`KeyCode`, `Local`, `MacAddress`, `NoAuthorization`, `VIN`): the 2.1 station
takes any of them (it checks only the length of `type`). A 2.0.1 station
answers `UnknownVariable` and leaves it out of its reports.
The network-profile variables (`NetworkConfigurationPriority`,
`ActiveNetworkProfile`, `NetworkProfileConnectionAttempts`) are registered on
`OCPPCommCtrlr` (#1155) on a station with `chargerCapabilities.networkFailover`, and
answer `UnknownVariable` on any other (see
[Network profile failover](../concepts/security-profiles.md#network-profile-failover-b10)).

HeartbeatInterval (#1424): Part 2 §2.1.5 gives it `minLimit > 0`, so a 2.x
SetVariables of `0` or less is Rejected with `ValueOutOfRange`. The bound is a
write check only (`writeMin`): the base report does not carry `minLimit` for it,
so the report stays byte-identical. A 1.6 ChangeConfiguration and operator
writes are not affected. On 2.x a BootNotification Accepted with `interval: 0`
keeps the configured interval running (B01.FR.04 adjusts only for
`interval > 0`); a positive `interval` drives the heartbeat but is not written
back into the variable.

## Reports: GetBaseReport and NotifyReport

`GetBaseReport` answers `Accepted` and then sends the report as `NotifyReport`
parts ([`baseReportV201.ts`](../../packages/core/src/cp/infrastructure/transport/v201/baseReportV201.ts),
#605). All three `reportBase` values are supported (B07.FR.12 asks for at
least `ConfigurationInventory` and `FullInventory`), so `NotSupported`
(B07.FR.02) cannot occur for a request the schema accepts; a station with
nothing to report answers `EmptyResultSet`.

| `reportBase`             | Contents                                                                                                                                                                                                                                      | Clause    |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| `FullInventory`          | Every registry entry the store has a value for (each EVSE-scoped entry once per EVSE).                                                                                                                                                        | B07.FR.08 |
| `ConfigurationInventory` | The entries the operator can set: a `ReadWrite` or `WriteOnly` attribute (this includes the 2.1 `Target` of `EVSE.Power`).                                                                                                                    | B07.FR.07 |
| `SummaryInventory`       | `AvailabilityState` of the Charging Station and of each EVSE; of a Connector only when it differs from its EVSE (it never does today, a connector has its EVSE's state). No Active / Problem / Tripped / Overload / Fallback variable exists. | B07.FR.09 |

The value of a `WriteOnly` variable is never reported (B07.FR.03). Only the
`Actual` attribute (and `Target` where one exists, with its `MinSet` /
`MaxSet` once set) is reported; the other attribute types of B07.FR.11 are not
modeled.

**Parts.** A report is cut into `NotifyReport` parts of at most
`DeviceDataCtrlr.ItemsPerMessage[GetReport]` entries and
`BytesPerMessage[GetReport]` bytes (the whole OCPP-J frame, measured as a
non-last part). An entry larger than the byte limit is sent alone. Every part
has the request's `requestId` (B07.FR.04, B08.FR.04), the first has `seqNo` 0
and `seqNo` grows by one (B07.FR.10, B08.FR.14), and every part but the last
has `tbc` true (B08.FR.05). `GetReport` uses the same parts. The two variables
are `ReadOnly` (the appendix words them as limits on the CSMS's request; the
simulator reuses them as its part size, so there is one number to read; it does not enforce them on an inbound GetBaseReport / GetReport, B08.FR.17). They are registry constants (`constant: true`), published at start-up with the other constants, and `deviceDataCtrlrKeys.ts` names their keys. The
parts are sent back to back, the way `NotifyMonitoringReport` is.

**GetReport `componentCriteria`** (B08.FR.05, FR.07-FR.10, FR.13, FR.15; #701;
`v201/reportCriteria.ts`). The criteria narrow the report to components: a
component satisfies `Active`, `Available` or `Enabled` when it has no variable of
that name or the variable is `true`, and satisfies `Problem` only when its
`Problem` variable is `true`. Several criteria are ORed, and the result is ANDed
with `componentVariable`. Today only `LocalAuthListCtrlr` and `AuthCacheCtrlr`
have an `Enabled` variable (`AuthCacheCtrlr` is `false` by default, so `Enabled`
leaves it out), no component has `Active`, `Available` or `Problem`, so `Active` /
`Available` report everything and `Problem` answers `EmptyResultSet`. Both
2.0.1 and 2.1 use the same handler.

## GetVariables and SetVariables results

Both handlers answer from the entry (#606). Every element of a request gets a
result (B05.FR.01, B06.FR.01); a result that is not `Accepted` carries
`attributeStatusInfo.reasonCode` where the appendices define one (2.0.1 and 2.1
Part 2 Appendices §5, same codes in both editions). Every `SetVariables`
result, whatever its status, repeats the requested `attributeType`, or says
`Actual` when the request named none (B05.FR.03, B05.FR.12). The first matching
row wins, in this order:

| Request                                                                                                               | `attributeStatus`                      | `reasonCode`          | Clause                             |
| --------------------------------------------------------------------------------------------------------------------- | -------------------------------------- | --------------------- | ---------------------------------- |
| More elements than `ItemsPerMessage[<message>]`: every element                                                        | `Rejected`                             | `TooManyElements`     | B05.FR.11, B06.FR.05               |
| Request payload longer than `BytesPerMessage[<message>]` (JSON, UTF-8): every element                                 | `Rejected`                             | `TooLargeElement`     | B05.FR.11, B06.FR.05               |
| Unknown component / variable                                                                                          | `UnknownComponent` / `UnknownVariable` | none                  | B05.FR.04, FR.05, B06.FR.06, FR.07 |
| Set: `attributeValue` longer than `ConfigurationValueSize` characters                                                 | `Rejected`                             | `TooLargeElement`     | Part 2 DeviceDataCtrlr             |
| `attributeType` the variable lacks                                                                                    | `NotSupportedAttributeType`            | none                  | B05.FR.06, B06.FR.08               |
| Set: value not of the variable's `dataType` (not an integer, decimal or `true` / `false`), or not in its `valuesList` | `Rejected`                             | `InvalidValue`        | B05.FR.07                          |
| Set: number below `min` or above `max`                                                                                | `Rejected`                             | `ValueOutOfRange`     | B05.FR.08                          |
| Set: the variable is `ReadOnly` (checked after the two rows above)                                                    | `Rejected`                             | `ReadOnly`            | B05.FR.09                          |
| Set: the store refuses a value the checks passed (for example an unknown `MemberList` member)                         | `Rejected`                             | `InvalidValue`        | B05.FR.07                          |
| Get: the variable is `WriteOnly`                                                                                      | `Rejected`                             | `WriteOnly`           | B06.FR.09                          |
| Get / Set: registered, but the store holds no value (a runtime value not published yet)                               | `Rejected`                             | `MissingDevModelInfo` | –                                  |

`ItemsPerMessage` and `BytesPerMessage` are the `DeviceDataCtrlr` variables
with the message as the instance (`GetVariables`, `SetVariables`), read-only
constants of 100 and 65536. Over the limit the spec allows a CALLERROR for
`GetVariables` (B06.FR.16 `OccurenceConstraintViolation`, B06.FR.17
`FormatViolation`) but requires nothing for `SetVariables`; the simulator
answers both with per-element results so the response keeps one result per
element, and applies nothing. The byte count is that of the request payload, not
of the OCPP-J frame around it.

`ConfigurationValueSize` (1000) and `ReportingValueSize` (2500) are read-only
constants at the schema's `maxLength` of `SetVariableData.attributeValue` and
`GetVariableResult.attributeValue` / `VariableAttribute.value`. They count
characters (code points), as `maxLength` does. A `GetVariables` value and a
`NotifyReport` value longer than `ReportingValueSize` are truncated, not
refused. At the default sizes the frame's schema validation already refuses a
longer `SetVariables` value with a CALLERROR; the per-element
`TooLargeElement` shows when an operator or scenario lowers the runtime key. An integer is `-?digits` only: `1e2`, `1.5`,
`+5` and padded values are `InvalidValue`.

### MinSet and MaxSet

`MinSet` and `MaxSet` bound the `Target` of a variable (Part 2 §3.2
`AttributeEnumType`; the Part 1 §4 fan-speed example: "the target may not be set
above / below this value"). Only a variable with a `Target` has them, which on a
2.1 station is `EVSE.Power`
([Variable monitoring](../concepts/variable-monitoring.md#target-attribute-21));
every other variable, and every variable on 2.0.1, answers
`NotSupportedAttributeType`. A configuration variable has no `Target` or limits
because its value is its setting and the #569 rule forbids an attribute that
changes nothing. Setting either takes a plain decimal and is kept in memory,
like a `Target`:

- a `Target` below `MinSet` or above `MaxSet` is `Rejected` / `ValueOutOfRange`;
- a `MinSet` above the current `Target`, or a `MaxSet` below it, is `Rejected` /
  `ValueOutOfRange` (#914): the limit is refused and the `Target` is never
  clamped, so the CSMS moves the `Target` first and then narrows the range;
- `MinSet` above `MaxSet` (or `MaxSet` below `MinSet`) is `Rejected` /
  `ValueOutOfRange`;
- `GetVariables` answers an empty string while one is unset (B06.FR.13), and
  `GetBaseReport` lists the attribute once it is set.

## Adding a variable

Add the value to the store first (a configuration key in `Configuration.ts`
or its `configurationKeysCore.ts` / `configurationKeysCustom.ts` groups,
or a runtime key a service publishes), then one entry to the variable table
file of its component (the `VARIABLES` of the registry spreads them). Give a writable entry its `effect` and make sure the behavior
exists; otherwise register it `ReadOnly`. The registry test then checks the
entry against the store.
