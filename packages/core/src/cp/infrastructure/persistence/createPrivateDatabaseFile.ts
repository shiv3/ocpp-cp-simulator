import type * as NodeFs from "node:fs";

/**
 * Give a state DB that does not exist yet the file mode 0600 (NEED-39).
 *
 * The DB holds each charge point's CSMS credentials (the 1.6
 * AuthorizationKey and the Basic Auth password) in plain text, so a file
 * created with the default 0644 would be readable by every local user.
 *
 * The empty file is created *before* SQLite opens it, with `O_EXCL`
 * (`"wx"`): that is atomic, never touches a file that already exists, and a
 * zero-byte file is a valid empty SQLite database, so the driver then
 * initialises it as usual. SQLite creates the `-wal` and `-shm` files with the
 * mode of the main file, so they follow. Nothing here opens an existing DB
 * file (a plain `open()` on a live SQLite file can drop its locks), and an
 * existing file is left exactly as it is, mode included: tightening a file the
 * user owns is their call, and the docs say how.
 *
 * The mode is `0600 & ~umask`, so a stricter umask is respected. Skipped on
 * Windows, where POSIX modes do not apply, and for `:memory:` and `file:`
 * URIs. Never throws: a failure is a warning, because a daemon that cannot
 * start is worse than a DB with the default mode.
 */
export function createPrivateDatabaseFile(path: string): void {
  if (
    process.platform === "win32" ||
    path === ":memory:" ||
    path === "" ||
    path.startsWith("file:")
  ) {
    return;
  }
  try {
    // Loaded at run time, not imported: core stays free of `node:*` imports
    // (scripts/check-package-boundaries.ts); this runs in a Bun or Node daemon.
    const fs = process.getBuiltinModule("node:fs") as typeof NodeFs;
    fs.closeSync(fs.openSync(path, "wx", 0o600));
  } catch (err) {
    // EEXIST: the usual case, an existing DB.
    if ((err as NodeJS.ErrnoException).code === "EEXIST") return;
    console.warn(
      `[state-db] could not create ${path} with mode 0600 (${
        err instanceof Error ? err.message : String(err)
      }); SQLite will create it with the default mode`,
    );
  }
}
