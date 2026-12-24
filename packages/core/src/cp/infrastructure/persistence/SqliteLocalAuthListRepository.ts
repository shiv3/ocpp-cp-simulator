import type {
  LocalAuthListState,
  LocalAuthorizationEntry,
} from "../../../station-kernel/localAuthList";
import type { Database } from "../../domain/persistence/Database";
import type { LocalAuthListRepository } from "../../domain/persistence/LocalAuthListRepository";

interface ListRow {
  version: number;
  entries: string;
}

/** One charge point's row of the `local_auth_list` table (D3). */
export class SqliteLocalAuthListRepository implements LocalAuthListRepository {
  constructor(
    private readonly chargePointId: string,
    private readonly database: Database,
  ) {}

  load(): LocalAuthListState | null {
    const row = this.database.get<ListRow>(
      "SELECT version, entries FROM local_auth_list WHERE cp_id = ?",
      [this.chargePointId],
    );
    if (!row) return null;
    return parseList(row);
  }

  save(state: LocalAuthListState): void {
    this.database.run(
      "INSERT INTO local_auth_list (cp_id, version, entries) VALUES (?, ?, ?) " +
        "ON CONFLICT (cp_id) DO UPDATE SET " +
        "version = excluded.version, entries = excluded.entries",
      [this.chargePointId, state.version, JSON.stringify(state.entries)],
    );
  }

  clear(): void {
    this.database.run("DELETE FROM local_auth_list WHERE cp_id = ?", [
      this.chargePointId,
    ]);
  }
}

/** The list a row holds, or null when it no longer parses to one (the row is
 *  skipped, as the other repositories skip a bad row). */
function parseList(row: ListRow): LocalAuthListState | null {
  if (!Number.isInteger(row.version)) return null;
  let entries: unknown;
  try {
    entries = JSON.parse(row.entries);
  } catch {
    return null;
  }
  if (typeof entries !== "object" || entries === null || Array.isArray(entries))
    return null;
  for (const entry of Object.values(entries)) {
    if (
      typeof entry !== "object" ||
      entry === null ||
      typeof (entry as { status?: unknown }).status !== "string"
    ) {
      return null;
    }
  }
  return {
    version: row.version,
    entries: entries as Record<string, LocalAuthorizationEntry>,
  };
}
