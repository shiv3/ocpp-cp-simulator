// ---------------------------------------------------------------------------
// Table formatting.
// ---------------------------------------------------------------------------

/** Right-pad-free, left-aligned column table — good enough for a terminal
 *  and for pasting into a markdown doc as-is (columns are `|`-free so it is
 *  not literally a markdown table; see the README for why). */
export function formatTable(
  headers: readonly string[],
  rows: readonly (readonly string[])[],
): string {
  const widths = headers.map((h, i) =>
    Math.max(h.length, ...rows.map((r) => (r[i] ?? "").length)),
  );
  const line = (cells: readonly string[]) =>
    cells
      .map((c, i) => c.padEnd(widths[i]!))
      .join("  ")
      .trimEnd();
  return [
    line(headers),
    line(widths.map((w) => "-".repeat(w))),
    ...rows.map(line),
  ].join("\n");
}
