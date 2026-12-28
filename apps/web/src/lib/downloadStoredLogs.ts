import { linesAreMissing } from "@ocpp-cp-simulator/trace/missingLogLines";
import type { ChargePointService } from "@ocpp-cp-simulator/client/interfaces/ChargePointService";

/**
 * Downloads every persisted log row of `cpIds` (in that order) as one JSON
 * Lines file, `ocpp-logs-<label>-<timestamp>.jsonl`: one entry per line,
 * which plays well with `jq -c`, grep and log analyzers. Rejects when the
 * runtime does not expose persisted logs or a read fails, before anything is
 * downloaded. The rows of a charge point whose older lines are gone follow a
 * line `{"cpId":…,"dropped":N}` (or `"cleared":true`); resolves to how many
 * lines are gone altogether.
 */
export async function downloadStoredLogs(
  service: Pick<ChargePointService, "listStoredLogs" | "getStoredLogsInfo">,
  cpIds: readonly string[],
  label: string,
): Promise<number> {
  const { listStoredLogs } = service;
  if (!listStoredLogs) {
    throw new Error("this runtime does not expose persisted logs");
  }
  let gone = 0;
  const perCp = await Promise.all(
    cpIds.map(async (cpId) => {
      const rows: object[] = await listStoredLogs.call(service, cpId);
      const info = await service.getStoredLogsInfo?.(cpId);
      if (!linesAreMissing(info)) return rows;
      const dropped = info.dropped ?? 0;
      gone += dropped;
      const missing = {
        cpId,
        ...(dropped > 0 ? { dropped } : { cleared: true }),
      };
      return [missing, ...rows];
    }),
  );
  const body = perCp
    .flat()
    .map((row) => JSON.stringify(row) + "\n")
    .join("");
  const blob = new Blob([body], { type: "application/x-ndjson" });
  const url = URL.createObjectURL(blob);
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const a = document.createElement("a");
  a.href = url;
  a.download = `ocpp-logs-${label}-${stamp}.jsonl`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  // Revoke on the next tick: Safari aborts a download whose URL is revoked
  // before it starts.
  setTimeout(() => URL.revokeObjectURL(url), 0);
  return gone;
}
