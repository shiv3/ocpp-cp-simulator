/**
 * What the runs of a station changed (SCN-13): a setting a scenario sets is
 * put back when the run ends, but only while it still holds the value the
 * runs wrote. A value somebody else changed in between (the CSMS by
 * ChangeConfiguration or SetVariables, the operator) stays.
 *
 * One ledger per setting and per station, shared by the runs on it, so two
 * runs on different connectors that change the same key do not undo each
 * other: the setting goes back to what it was before the first of them when
 * the last of them ends, if nobody else changed it meanwhile.
 */
export class StationSettingLedger<T> {
  private entry: { original: T; lastWritten: T; runs: Set<object> } | undefined;

  /**
   * A run wrote `written` over `current` (the value read just before the
   * write). A write that changed nothing (refused, or the same value) is not
   * recorded.
   */
  wrote(run: object, current: T, written: T): void {
    if (Object.is(current, written)) return;
    const entry = this.entry;
    if (entry && Object.is(entry.lastWritten, current)) {
      // The chain of the runs' own writes goes on.
      entry.lastWritten = written;
      entry.runs.add(run);
      return;
    }
    // Nothing recorded, or somebody else changed the value since the last
    // run write: what is to be put back is what is there now.
    this.entry = {
      original: current,
      lastWritten: written,
      runs: new Set(entry?.runs).add(run),
    };
  }

  /**
   * A run ended. Returns the value to put back, or `undefined` for nothing:
   * other runs still hold the setting, the run wrote none, or the value is no
   * longer the one the runs wrote.
   */
  ended(run: object, current: T): { readonly value: T } | undefined {
    const entry = this.entry;
    if (!entry?.runs.delete(run)) return undefined;
    if (entry.runs.size > 0) return undefined;
    this.entry = undefined;
    return Object.is(entry.lastWritten, current)
      ? { value: entry.original }
      : undefined;
  }
}

/** Ledgers per owner object (a station's configuration, a connector). */
export class LedgerRegistry<K extends object, T> {
  private readonly byOwner = new WeakMap<
    K,
    Map<string, StationSettingLedger<T>>
  >();

  ledger(owner: K, setting: string): StationSettingLedger<T> {
    let settings = this.byOwner.get(owner);
    if (!settings) this.byOwner.set(owner, (settings = new Map()));
    let ledger = settings.get(setting);
    if (!ledger)
      settings.set(setting, (ledger = new StationSettingLedger<T>()));
    return ledger;
  }
}
