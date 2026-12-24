import { describe, expect, it } from "vitest";

import {
  StationValueError,
  createManyParamsSchema,
  expandStationTemplate,
} from "../index";

describe("expandStationTemplate", () => {
  it("expands {n} like the id pattern and leaves {v:..} alone without a row", () => {
    expect(expandStationTemplate("pw-{n:03}-{v:k}", 7)).toBe("pw-007-{v:k}");
  });

  it("takes {v:key} from the row, mixed with {n}", () => {
    expect(
      expandStationTemplate("{v:site}-{n:02}-{v:serial}", 5, {
        site: "A",
        serial: "S9",
      }),
    ).toBe("A-05-S9");
  });

  it("never rescans a substituted value", () => {
    expect(expandStationTemplate("{v:x}", 3, { x: "{n}{v:x}" })).toBe(
      "{n}{v:x}",
    );
  });

  it("throws a value-free error for a missing key", () => {
    expect(() => expandStationTemplate("{v:nope}", 1, { a: "secret" })).toThrow(
      StationValueError,
    );
    try {
      expandStationTemplate("{v:nope}", 1, { a: "secret" });
    } catch (err) {
      expect(String(err)).not.toContain("secret");
    }
  });

  it("does not treat prototype names as keys", () => {
    expect(() => expandStationTemplate("{v:toString}", 1, {})).toThrow(
      StationValueError,
    );
  });
});

describe("createManyParamsSchema per-station fields", () => {
  const base = { wsUrl: "ws://h/", count: 2, idPattern: "CP{n}" };
  it("accepts rows of strings and the flag", () => {
    expect(
      createManyParamsSchema.safeParse({
        ...base,
        stationValues: [{ a: "1" }, { a: "2" }],
        expandStationFields: true,
      }).success,
    ).toBe(true);
  });
  it("rejects non-string values and bad keys", () => {
    expect(
      createManyParamsSchema.safeParse({ ...base, stationValues: [{ a: 1 }] })
        .success,
    ).toBe(false);
    expect(
      createManyParamsSchema.safeParse({
        ...base,
        stationValues: [{ "a b": "1" }],
      }).success,
    ).toBe(false);
  });
});
