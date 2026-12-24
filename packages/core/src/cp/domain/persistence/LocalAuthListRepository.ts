import type { LocalAuthListState } from "../../../station-kernel/localAuthList";

/**
 * Where one charge point's local authorization list is kept (D3 of
 * docs/analyses/station-core.md): the list and its version, so a restart finds
 * both as the CSMS left them (a list that did not survive would answer
 * `GetLocalListVersion` with a version the station no longer holds).
 * A failure throws; `LocalAuthListManager` logs it and carries on in memory.
 *
 * `SqliteLocalAuthListRepository` uses the `local_auth_list` table;
 * {@link NoopLocalAuthListRepository} backs a charge point without a database.
 */
export interface LocalAuthListRepository {
  /** The stored list, or `null` when none is stored. */
  load(): LocalAuthListState | null;
  save(state: LocalAuthListState): void;
  /** Forget the stored list: it holds nothing any more. */
  clear(): void;
}

/** A charge point without a database: nothing is stored. */
export class NoopLocalAuthListRepository implements LocalAuthListRepository {
  load(): LocalAuthListState | null {
    return null;
  }

  save(_state: LocalAuthListState): void {}

  clear(): void {}
}
