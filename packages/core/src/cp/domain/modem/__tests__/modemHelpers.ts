import type { ModemRepository } from "../../persistence/ModemRepository";
import { stationStoreWith } from "../../persistence/noDatabaseRepositories";
import type { StationState } from "../../services/StationState";
import { CellularModem, type ModemConfig } from "../CellularModem";

/** A modem over `repository`, restored from the row it holds as at start. */
export function modemOn(
  cpId: string,
  config: ModemConfig,
  repository: ModemRepository,
  station?: StationState,
): CellularModem {
  const store = stationStoreWith({ modem: repository });
  return new CellularModem(cpId, config, store, station, store.load().modem);
}

export function restoreOn(
  cpId: string,
  repository: ModemRepository,
  station?: StationState,
): CellularModem | null {
  const store = stationStoreWith({ modem: repository });
  return CellularModem.restore(cpId, store.load().modem, store, station);
}
