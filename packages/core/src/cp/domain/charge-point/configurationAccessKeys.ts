// Split out of ConfigurationStore.ts (#877).

/**
 * Keys whose accessibility is chosen per station by a boolean custom key
 * (#922): `AuthorizeRemoteTxRequests` is read-only while
 * `AuthorizeRemoteTxRequestsReadOnly` is true. The store swaps the `readonly`
 * flag on its own entry, so every reader of `entry.key.readonly`
 * (ChangeConfiguration, GetConfiguration, the operator's key list, and on 2.x
 * SetVariables / GetBaseReport through `effectiveMutability`) sees it.
 */
export const ACCESS_KEYS: ReadonlyMap<string, string> = new Map([
  ["AuthorizeRemoteTxRequests", "AuthorizeRemoteTxRequestsReadOnly"],
]);

/** The access keys themselves: read-only for the CSMS, operator-writable. */
export const ACCESS_KEY_NAMES: ReadonlySet<string> = new Set([
  ...ACCESS_KEYS.values(),
  // #926: operator-only simulator switches (read-only for the CSMS).
  "RealLogUpload",
  "DiagnosticBundle",
  "LogUploadAllowPrivateHosts",
  // #569: opt-in to the CSMS URL change (SimCsmsUrl), daemon-hosted 1.6J.
  "SimCsmsUrlChange",
]);
