import type { Database, SqlParam } from "../../domain/persistence/Database";
import type { DisplayMessageRepository } from "../../domain/persistence/DisplayMessageRepository";
import type { DisplayMessage } from "../../domain/display/DisplayMessageStore";

/**
 * The display messages of one charge point in the `display_messages` table
 * (O01.FR.10): one row per message id, the `MessageInfoType` as set in
 * `message` (JSON). A failure is logged, never thrown (#878: the domain
 * port's contract).
 */
export class SqliteDisplayMessageRepository implements DisplayMessageRepository {
  constructor(
    private readonly chargePointId: string,
    private readonly database: Database,
  ) {}

  load(): DisplayMessage[] {
    try {
      const rows = this.database.all<{ message: string }>(
        "SELECT message FROM display_messages WHERE cp_id = ? " +
          "ORDER BY message_id ASC",
        [this.chargePointId],
      );
      const out: DisplayMessage[] = [];
      for (const row of rows) {
        const message = parseMessage(row.message);
        if (message) out.push(message);
      }
      return out;
    } catch (err) {
      console.error("Failed to load display messages:", err);
      return [];
    }
  }

  save(message: DisplayMessage): void {
    this.run(
      "INSERT INTO display_messages (cp_id, message_id, message) " +
        "VALUES (?, ?, ?) " +
        "ON CONFLICT (cp_id, message_id) DO UPDATE SET message = excluded.message",
      [this.chargePointId, message.id, JSON.stringify(message)],
    );
  }

  delete(id: number): void {
    this.run(
      "DELETE FROM display_messages WHERE cp_id = ? AND message_id = ?",
      [this.chargePointId, id],
    );
  }

  private run(sql: string, params: SqlParam[]): void {
    try {
      this.database.run(sql, params);
    } catch (err) {
      console.error("Failed to persist display message:", err);
    }
  }
}

function parseMessage(raw: string): DisplayMessage | null {
  try {
    const value = JSON.parse(raw) as Partial<DisplayMessage> | null;
    if (
      value === null ||
      typeof value !== "object" ||
      typeof value.id !== "number" ||
      typeof value.priority !== "string" ||
      typeof value.message?.format !== "string" ||
      typeof value.message?.content !== "string"
    ) {
      return null;
    }
    return value as DisplayMessage;
  } catch {
    return null;
  }
}
