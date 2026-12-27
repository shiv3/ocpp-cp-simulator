import {
  emptyStationDocument,
  withSlice,
  type SliceName,
  type StationDocument,
  type StationSlices,
} from "../../../station-kernel/stationDocument";

/**
 * The one owner of a station's state document (docs/analyses/station-core.md,
 * `StationDocument`): a plain JSON value that holds the slices that have moved
 * out of their old owners. A slice changes in one way only, {@link apply} with
 * a pure function of the kernel (`station-kernel/`); the classes that used to
 * own the data (`LocalAuthListManager`, `StationTimers`, ...) are windows that
 * read a slice here and write it through this class, and keep no copy of their
 * own.
 *
 * The value is immutable: every change makes a new document, so what a caller
 * read is never changed under it. A slice that holds nothing is absent, not
 * empty. Nothing here stores, logs or reads a clock: persisting what changed
 * is the window's job until the store of M11.
 */
export class StationState {
  private doc: StationDocument = emptyStationDocument();
  private readonly watchers: Array<{
    readonly names: ReadonlySet<SliceName>;
    readonly around: (change: () => void) => void;
  }> = [];

  /** The whole document: every slice that holds something. */
  document(): StationDocument {
    return this.doc;
  }

  /** One slice, or `undefined` while it holds nothing. */
  get<K extends SliceName>(name: K): StationSlices[K] | undefined {
    return this.doc[name];
  }

  /**
   * Change slice `name` with a pure function of its current value: `step`
   * returns the slice to keep (`undefined` for none) and what the caller wants
   * to know about the change. Returns the latter.
   */
  apply<K extends SliceName, R>(
    name: K,
    step: (current: StationSlices[K] | undefined) => {
      readonly next: StationSlices[K] | undefined;
      readonly result: R;
    },
  ): R {
    const { next, result } = step(this.doc[name]);
    this.put(name, next);
    return result;
  }

  /** Set slice `name` as it is, e.g. as it was read back from storage. */
  put<K extends SliceName>(name: K, value: StationSlices[K] | undefined): void {
    if (this.doc[name] === value) return;
    let change = (): void => {
      this.doc = withSlice(this.doc, name, value);
    };
    for (const { names, around } of this.watchers) {
      if (!names.has(name)) continue;
      const inner = change;
      change = () => around(inner);
    }
    change();
  }

  /**
   * Run every later change of the named slices through `around`, which has to
   * make it: for an owner of something computed from them that must be brought
   * up to date before the change and started anew after it.
   */
  watch(
    names: readonly SliceName[],
    around: (change: () => void) => void,
  ): void {
    this.watchers.push({ names: new Set(names), around });
  }
}
