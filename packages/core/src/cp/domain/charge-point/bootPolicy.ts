// `chargerCapabilities.boot`: when a station sends the BootNotification that
// follows a socket open. Only the automatic boot of an open is shaped; a
// Reset, a firmware update and a CSMS TriggerMessage send it as before.

export interface BootPolicy {
  /** `normal` (default): the boot follows the open. `untilTrigger`: none is
   *  sent until the CSMS asks for it with a TriggerMessage. */
  readonly mode?: "normal" | "untilTrigger";
  /** Wait this long (station clock) after the open before the boot. */
  readonly delayMs?: number;
}

const KEYS = ["mode", "delayMs"];
/** Longest delay: one hour. */
export const MAX_BOOT_DELAY_MS = 3_600_000;

/** Why `value` is malformed, or `null`. */
export function bootPolicyProblem(value: unknown): string | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return "boot must be an object";
  }
  const v = value as Record<string, unknown>;
  const stray = Object.keys(v).find((k) => !KEYS.includes(k));
  if (stray !== undefined) return `boot.${stray} is not a field`;
  if (
    v.mode !== undefined &&
    v.mode !== "normal" &&
    v.mode !== "untilTrigger"
  ) {
    return 'boot.mode must be "normal" or "untilTrigger"';
  }
  if (v.delayMs !== undefined) {
    if (
      typeof v.delayMs !== "number" ||
      !Number.isInteger(v.delayMs) ||
      v.delayMs < 0 ||
      v.delayMs > MAX_BOOT_DELAY_MS
    ) {
      return `boot.delayMs must be an integer from 0 to ${MAX_BOOT_DELAY_MS}`;
    }
    if (v.mode === "untilTrigger" && v.delayMs > 0) {
      return 'boot.delayMs does not go with mode "untilTrigger": no boot is sent on its own';
    }
  }
  return null;
}
