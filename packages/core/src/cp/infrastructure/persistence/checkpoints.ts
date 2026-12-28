import type { Database } from "../../domain/persistence/Database";
import type {
  CheckpointedStore,
  CheckpointSchedule,
} from "../../domain/persistence/ConnectorRuntimeRepository";
import { realClock, type SimClock, type TimerHandle } from "../../shared/clock";
import { withTransaction } from "./transaction";

/** Wall time an unsaved register may wait for a checkpoint of its own. */
export const CHECKPOINT_WITHIN_MS = 5_000;

/** The schedules that have something to write. */
const waiting = new Set<Checkpoints>();
const schedules = new WeakMap<Database, Checkpoints>();

/**
 * The stores of one database whose rows are behind memory, and the one timer
 * that bounds for how long. The bound is wall time whatever clock the
 * stations run on: what it limits is the loss when the process dies.
 */
export class Checkpoints implements CheckpointSchedule {
  private readonly behind = new Set<CheckpointedStore>();
  private timer: TimerHandle | null = null;

  constructor(
    private readonly database: Database,
    private readonly wall: SimClock = realClock,
  ) {}

  note(store: CheckpointedStore): void {
    this.behind.add(store);
    if (this.timer !== null) return;
    waiting.add(this);
    this.timer = this.wall.setTimeout(() => {
      this.timer = null;
      this.all();
    }, CHECKPOINT_WITHIN_MS);
    // A clean exit writes through the teardown of its stations.
    (this.timer as unknown as { unref?: () => void }).unref?.();
  }

  settled(store: CheckpointedStore): void {
    this.behind.delete(store);
    if (this.behind.size > 0) return;
    waiting.delete(this);
    if (this.timer !== null) this.wall.clearTimeout(this.timer);
    this.timer = null;
  }

  /** Write everything that is behind, in one database transaction. */
  all(): void {
    const stores = [...this.behind];
    if (stores.length === 0) return;
    const undo: Array<() => void> = [];
    try {
      withTransaction(this.database, () => {
        for (const store of stores) undo.push(store.writeBehind());
      });
    } catch (err) {
      console.warn("[state] failed to store the connectors:", err);
      for (const again of undo) again();
    }
  }
}

/** The schedule every station stored in `database` shares. */
export function checkpointsOf(database: Database): Checkpoints {
  let schedule = schedules.get(database);
  if (!schedule) {
    schedule = new Checkpoints(database);
    schedules.set(database, schedule);
  }
  return schedule;
}

/** Write what is behind in every database of this process. */
export function checkpointAll(): void {
  for (const schedule of [...waiting]) schedule.all();
}
