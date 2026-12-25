import { describe, expect, it } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { scenarioTemplates } from "@ocpp-cp-simulator/core/utils/scenarioTemplates";

// CONTRACT TEST (#346): every published template id, the assertion ids of each
// template and the OCPP versions it declares. They only grow.
//
// The TCK and every `suite run --json` consumer name templates and assertions
// by id (`cert16-tc010-remote-start`, `remote-start-accepted`), and a template
// declaring `1.6` is selected by version. So:
//   - a template id never disappears or changes: rename it by registering the
//     old id as an alias entry for at least one minor release;
//   - an assertion id of a template never disappears or changes: add a new
//     assertion instead of renaming, keep the old one for a release;
//   - the declared OCPP versions of a template never shrink.
// A NEW template, a new assertion or a new version needs no change to a test,
// but is added to the pin file so it is protected from then on:
//
//   UPDATE_CONTRACT_PINS=1 bun test apps/cli/src/__tests__/tck-contract/tck.templatePins
//
// That run only ever appends; it never removes or rewrites an entry. Do not
// edit templates.pin.json by hand to make a rename pass.
// Policy: docs/concepts/contract-stability.md.

const PIN_FILE = fileURLToPath(
  new URL("./templates.pin.json", import.meta.url),
);

interface Pin {
  readonly assertions: readonly string[];
  readonly ocppVersions: readonly string[];
}
type Pins = Record<string, Pin>;

function readPins(): Pins {
  return JSON.parse(readFileSync(PIN_FILE, "utf8")) as Pins;
}

function current(): Pins {
  return Object.fromEntries(
    scenarioTemplates.map((t) => [
      t.id,
      {
        assertions: t.assertions.map((a) => a.id),
        ocppVersions: [...t.ocppVersions],
      },
    ]),
  );
}

/** The pins plus whatever is new; nothing is removed or changed. */
function appended(pins: Pins, now: Pins): Pins {
  const out: Pins = {};
  for (const id of new Set([...Object.keys(pins), ...Object.keys(now)])) {
    const pinned = pins[id];
    const live = now[id];
    out[id] = {
      assertions: [
        ...(pinned?.assertions ?? []),
        ...(live?.assertions ?? []).filter(
          (a) => !(pinned?.assertions ?? []).includes(a),
        ),
      ],
      ocppVersions: [
        ...(pinned?.ocppVersions ?? []),
        ...(live?.ocppVersions ?? []).filter(
          (v) => !(pinned?.ocppVersions ?? []).includes(v),
        ),
      ],
    };
  }
  return Object.fromEntries(
    Object.entries(out).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  );
}

if (process.env.UPDATE_CONTRACT_PINS === "1") {
  writeFileSync(
    PIN_FILE,
    `${JSON.stringify(appended(readPins(), current()), null, 2)}\n`,
  );
}

describe("TCK contract: template and assertion ids only grow (#346)", () => {
  const pins = readPins();
  const now = current();

  it("pins at least every cert16-* id the TCK addresses", () => {
    expect(
      Object.keys(pins).filter((id) => id.startsWith("cert16-")).length,
    ).toBeGreaterThanOrEqual(47);
  });

  it.each(Object.keys(pins))("%s still resolves with its assertions", (id) => {
    const live = now[id];
    expect(
      live,
      `template ${id} is gone: keep it as an alias entry`,
    ).toBeDefined();
    const missing = pins[id].assertions.filter(
      (a) => !live.assertions.includes(a),
    );
    expect(missing, `assertion ids of ${id} that disappeared`).toEqual([]);
    const lostVersions = pins[id].ocppVersions.filter(
      (v) => !live.ocppVersions.includes(v),
    );
    expect(lostVersions, `OCPP versions ${id} no longer declares`).toEqual([]);
  });

  it("every template is pinned (run with UPDATE_CONTRACT_PINS=1 after adding one)", () => {
    const unpinned = Object.entries(now).flatMap(([id, live]) => {
      const pinned = pins[id];
      if (!pinned) return [id];
      return live.assertions.some((a) => !pinned.assertions.includes(a)) ||
        live.ocppVersions.some((v) => !pinned.ocppVersions.includes(v))
        ? [id]
        : [];
    });
    expect(unpinned).toEqual([]);
  });

  it("no assertion id repeats within a template", () => {
    for (const t of scenarioTemplates) {
      const ids = t.assertions.map((a) => a.id);
      expect(new Set(ids).size, t.id).toBe(ids.length);
    }
  });
});
