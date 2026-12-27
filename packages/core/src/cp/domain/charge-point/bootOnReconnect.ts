/**
 * `"spec"`: after an automatic reconnect the station sends no BootNotification
 * while its content, its identity and its CSMS URL are those of the last
 * Accepted one (OCPP-J 1.6 §5.4, 2.0.1 Part 4 §5.4); a first connection, a
 * reboot, an unanswered, Pending or Rejected last boot, changed data and a
 * TriggerMessage still boot. `"always"`: every connect boots, as many real
 * stations do. `"never"`: no automatic reconnect boots, whatever changed
 * (breaks the spec, for negative tests).
 */
export type BootOnReconnectMode = "spec" | "always" | "never";

export const BOOT_ON_RECONNECT_MODES: readonly BootOnReconnectMode[] = [
  "spec",
  "always",
  "never",
];

/**
 * The mode in force. On 2.x the older boolean key `BootOnReconnect` is a view
 * of the same setting and the later write wins: its default is
 * `option === "always"`, so `true` means `"always"`, and `false` after an
 * `"always"` option means `"spec"`; a `false` that was only the default leaves
 * `"spec"` or `"never"` as set. On 1.6 the key does not exist (`undefined`).
 */
export function effectiveBootOnReconnect(
  option: BootOnReconnectMode | undefined,
  key: boolean | undefined,
): BootOnReconnectMode {
  const mode = option ?? "spec";
  if (key === undefined) return mode;
  if (key) return "always";
  return mode === "always" ? "spec" : mode;
}
