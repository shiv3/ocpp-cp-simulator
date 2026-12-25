import type { DisplayMessage } from "../../../station-kernel/displayMessages";

/**
 * One charge point's OCPP 2.x display messages, so they survive a power
 * cycle or reboot (O01.FR.10, O02.FR.10).
 *
 * A storage failure is logged and never thrown: a read answers as if
 * nothing were stored.
 *
 * `SqliteDisplayMessageRepository` uses the `display_messages` table;
 * {@link NoopDisplayMessageRepository} backs a charge point without a
 * database.
 */
export interface DisplayMessageRepository {
  /** Stored messages by increasing id; unreadable rows are skipped. */
  load(): DisplayMessage[];
  /** Insert or replace the message with this id. */
  save(message: DisplayMessage): void;
  delete(id: number): void;
}

/** A charge point without a database: every call is a no-op. */
export class NoopDisplayMessageRepository implements DisplayMessageRepository {
  load(): DisplayMessage[] {
    return [];
  }

  save(_message: DisplayMessage): void {}

  delete(_id: number): void {}
}
