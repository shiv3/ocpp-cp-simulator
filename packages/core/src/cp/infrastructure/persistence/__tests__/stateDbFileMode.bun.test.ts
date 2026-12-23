// Runs under `bun test` (bun:sqlite). NEED-39: the state DB holds CSMS
// credentials in plain text, so a file the daemon creates is 0600.
import { afterEach, describe, expect, it } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { BunSqliteDatabase } from "../BunSqliteDatabase";

const dirs: string[] = [];
const tempDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "statedb-mode-"));
  dirs.push(dir);
  return dir;
};
const modeOf = (path: string): number => statSync(path).mode & 0o777;

afterEach(() => {
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe.skipIf(process.platform === "win32")("state DB file mode", () => {
  it("creates a new DB file, and its -wal/-shm, with mode 0600", () => {
    const dir = tempDir();
    const file = join(dir, "nested", "state.db");
    const db = BunSqliteDatabase.open(file);
    try {
      db.run("CREATE TABLE IF NOT EXISTS t (x INTEGER)");
      db.run("INSERT INTO t (x) VALUES (1)");
      expect(modeOf(file)).toBe(0o600);
      for (const suffix of ["-wal", "-shm"]) {
        if (existsSync(file + suffix))
          expect(modeOf(file + suffix)).toBe(0o600);
      }
    } finally {
      db.close();
    }
  });

  it("leaves the mode of an existing DB file alone, and keeps its data", () => {
    const dir = tempDir();
    const file = join(dir, "state.db");
    BunSqliteDatabase.open(file).close();
    chmodSync(file, 0o644);

    const db = BunSqliteDatabase.open(file);
    try {
      expect(modeOf(file)).toBe(0o644);
      expect(
        db.all<{ name: string }>(
          "SELECT name FROM sqlite_master WHERE name = 'charge_points'",
        ),
      ).toHaveLength(1);
    } finally {
      db.close();
    }
  });

  it("opens an existing empty file the user pre-created, unchanged", () => {
    const dir = tempDir();
    const file = join(dir, "state.db");
    writeFileSync(file, "", { mode: 0o640 });
    chmodSync(file, 0o640);
    BunSqliteDatabase.open(file).close();
    expect(modeOf(file)).toBe(0o640);
  });
});
