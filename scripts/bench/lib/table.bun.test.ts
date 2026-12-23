// Unit tests for the pure logic in lib.ts — flag validation, the Prometheus
// exposition parser, and histogram diffing/quantile math. Runs under `bun
// test` (picked up by `bun.test` name filter, see package.json's `test:bun`).
import { describe, expect, it } from "bun:test";
import { formatTable } from "../lib.ts";

describe("formatTable", () => {
  it("aligns columns to the widest cell", () => {
    const out = formatTable(
      ["N", "p50"],
      [
        ["10", "5ms"],
        ["200", "120ms"],
      ],
    );
    const lines = out.split("\n");
    expect(lines[0]).toBe("N    p50");
    expect(lines[1]).toBe("---  -----");
    expect(lines[3]).toBe("200  120ms");
  });
});
