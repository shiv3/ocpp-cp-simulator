import type { LogEntry } from "./Logger";

/** What a store still holds, for a reader who must know what is missing. */
export interface LogStoreInfo {
  readonly kept: number;
  /** Lines a limit removed since the store was created or cleared. */
  readonly dropped: number;
  /** Somebody cleared the store: what was before is missing, uncounted. */
  readonly cleared: boolean;
}

/**
 * The log lines of one station in the order they were written. That order is
 * the only one it knows: simulated time can stand still or go back (#1739), so
 * "oldest" is the line written first.
 */
export class LogStore {
  private lines: Array<LogEntry | undefined> = [];
  /** Where the oldest line kept is in `lines`. */
  private head = 0;
  private removed = 0;
  private cleared = false;
  private limit = Number.POSITIVE_INFINITY;

  constructor(private budget: LogBudget | null = null) {}

  get size(): number {
    return this.lines.length - this.head;
  }

  /** Keep the newest `max` lines. With `0` a line is neither kept nor counted. */
  setLimit(max: number): void {
    this.limit = Math.max(0, max);
    while (this.size > this.limit) this.dropOldest();
  }

  add(line: LogEntry): void {
    if (this.limit === 0) return;
    this.lines.push(line);
    this.budget?.added(this);
    if (this.size > this.limit) this.dropOldest();
  }

  dropOldest(): void {
    if (this.size === 0) return;
    this.lines[this.head++] = undefined;
    this.removed++;
    // Moving the rest down once half is empty keeps a removal cheap.
    if (this.head * 2 > this.lines.length) {
      this.lines = this.lines.slice(this.head);
      this.head = 0;
    }
    this.budget?.removed(this, 1);
  }

  clear(): void {
    const { size } = this;
    this.cleared ||= size + this.removed > 0;
    this.lines = [];
    this.head = 0;
    this.removed = 0;
    if (size > 0) this.budget?.removed(this, size);
  }

  /** The station is gone: whoever still holds its log can read it, but it no
   *  longer counts among the lines of the process. */
  leaveBudget(): void {
    if (this.size > 0) this.budget?.removed(this, this.size);
    this.budget = null;
  }

  all(): LogEntry[] {
    return this.lines.slice(this.head) as LogEntry[];
  }

  /** The line written first of those kept. */
  oldest(): LogEntry | undefined {
    return this.lines[this.head];
  }

  info(): LogStoreInfo {
    return {
      kept: this.size,
      dropped: this.removed,
      cleared: this.cleared,
    };
  }
}

/**
 * The most lines all stores of a process keep together. Over it, the store that
 * holds most loses its oldest line, so a busy station does not push out the few
 * lines of a quiet one. The stores are kept by their size: every step is a
 * constant amount of work, however many stations there are.
 */
export class LogBudget {
  private readonly sizes = new Map<LogStore, number>();
  private readonly bySize = new Map<number, Set<LogStore>>();
  private largest = 0;
  private total = 0;

  constructor(private readonly max: number) {}

  added(store: LogStore): void {
    this.total++;
    this.move(store, (this.sizes.get(store) ?? 0) + 1);
    if (this.total > this.max) this.firstOfLargest()?.dropOldest();
  }

  removed(store: LogStore, lines: number): void {
    this.total -= lines;
    this.move(store, (this.sizes.get(store) ?? lines) - lines);
  }

  private firstOfLargest(): LogStore | undefined {
    return this.bySize.get(this.largest)?.values().next().value;
  }

  private move(store: LogStore, size: number): void {
    const before = this.sizes.get(store);
    if (before !== undefined) {
      const peers = this.bySize.get(before)!;
      peers.delete(store);
      if (peers.size === 0) this.bySize.delete(before);
    }
    if (size === 0) {
      this.sizes.delete(store);
    } else {
      this.sizes.set(store, size);
      const peers = this.bySize.get(size);
      if (peers) peers.add(store);
      else this.bySize.set(size, new Set([store]));
    }
    this.largest = Math.max(this.largest, size);
    while (this.largest > 0 && !this.bySize.has(this.largest)) this.largest--;
  }
}
