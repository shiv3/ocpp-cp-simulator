import type { SnapshotPart } from "../../../station-kernel/snapshot";
import type { StoredPendingMessage } from "../persistence/PendingMessageRepository";

/** Version of the `outbox` part of a station snapshot. */
export const OUTBOX_PART_VERSION = 1;

/** One waiting message in the snapshot: the stored row with its payload as
 *  JSON rather than as text. */
export interface OutboxEntry {
  readonly messageId: string;
  readonly action: string;
  readonly connectorId: number | null;
  readonly payload: unknown;
  readonly attempts: number;
  readonly createdAt: string;
  readonly seq: number | null;
}

/** The messages a station keeps for delivery, in the order they will be
 *  replayed in (`rows` come by ascending `seq`). A row whose payload is not
 *  JSON is left out: the queue drops it when it loads, too. */
export function outboxPart(
  rows: readonly StoredPendingMessage[],
): SnapshotPart {
  const data: OutboxEntry[] = [];
  for (const row of rows) {
    try {
      data.push({ ...row, payload: JSON.parse(row.payload) as unknown });
    } catch {
      // Not replayable, so not part of the station's state.
    }
  }
  return { v: OUTBOX_PART_VERSION, data };
}
