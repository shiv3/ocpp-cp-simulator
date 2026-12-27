import type { StationOptionPath } from "@ocpp-cp-simulator/contracts/stationOptions";
import type { BaseNodeData } from "./nodeData";

/**
 * Station Option Node Data (1.18) — sets one station option
 * (`boot.onReconnect`, `meter.decimalSeparator`, ...) for this run, in the
 * `scenario` layer of the station options. `set` (default) needs `value`, as
 * text (`true`/`false` for a flag, a comma separated list for a list);
 * `unset` takes back what this run wrote for `option`. Whatever the run wrote
 * is gone when it ends, is cancelled or fails, and when the station is
 * removed; a reboot does not drop it while the run goes on. Runs on one station: the later write wins, and when it ends the
 * value of the older run still going shows again.
 */
export type StationOptionNodeData = BaseNodeData & {
  action?: "set" | "unset";
  option: StationOptionPath;
  value?: string;
};
