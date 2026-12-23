import { describe, expect, it } from "vitest";

import { ConfigurationStore } from "../../../../domain/charge-point/ConfigurationStore";
import {
  CONFIGURATION_VALUE_MAX_SIZE,
  DEVICE_DATA_CTRLR_KEYS,
  REPORTING_VALUE_MAX_SIZE,
  VARIABLES_REQUEST_MAX_ITEMS,
} from "../../../../domain/device-model/deviceDataCtrlrKeys";
import {
  configurationValueSize,
  reportingValueSize,
  variablesRequestLimitViolation,
} from "../variablesRequestLimits";
import { REASON } from "../variableStatusInfo";

function store(values: Record<string, number> = {}): ConfigurationStore {
  return new ConfigurationStore(
    Object.entries(values).map(([name, value]) => ({
      key: { name, required: false, readonly: false, type: "integer" },
      value,
    })) as never,
  );
}

// 2.0.1 B05.FR.11: the CSMS shall not send more SetVariableData elements than
// ItemsPerMessageSetVariables reports; B06 the same for GetVariables.
describe("variablesRequestLimitViolation (#606)", () => {
  it("passes a request inside the default limits", () => {
    expect(
      variablesRequestLimitViolation(
        "GetVariables",
        { getVariableData: [] },
        3,
        store(),
      ),
    ).toBeUndefined();
  });

  it("answers TooManyElements above the item limit, using the station's own value", () => {
    const s = store({ [DEVICE_DATA_CTRLR_KEYS.itemsPerSetVariables]: 2 });
    expect(
      variablesRequestLimitViolation("SetVariables", {}, 2, s),
    ).toBeUndefined();
    const over = variablesRequestLimitViolation("SetVariables", {}, 3, s);
    expect(over?.reasonCode).toBe(REASON.tooManyElements);
    expect(over?.additionalInfo).toContain("at most 2 per SetVariables");
  });

  it("falls back to the default item limit when the station has no such key", () => {
    expect(
      variablesRequestLimitViolation(
        "GetVariables",
        {},
        VARIABLES_REQUEST_MAX_ITEMS,
        store(),
      ),
    ).toBeUndefined();
    expect(
      variablesRequestLimitViolation(
        "GetVariables",
        {},
        VARIABLES_REQUEST_MAX_ITEMS + 1,
        store(),
      )?.reasonCode,
    ).toBe(REASON.tooManyElements);
  });

  it("answers TooLargeElement above the byte limit, measured as UTF-8 JSON", () => {
    const s = store({ [DEVICE_DATA_CTRLR_KEYS.bytesPerGetVariables]: 20 });
    const small = { a: "x" };
    expect(
      variablesRequestLimitViolation("GetVariables", small, 1, s),
    ).toBeUndefined();
    const big = { a: "あ".repeat(10) };
    // 10 three-byte characters: more than 20 bytes, fewer than 20 characters.
    expect("あ".repeat(10).length).toBeLessThan(20);
    expect(
      variablesRequestLimitViolation("GetVariables", big, 1, s)?.reasonCode,
    ).toBe(REASON.tooLargeElement);
  });

  it("checks the item count before the size", () => {
    const s = store({
      [DEVICE_DATA_CTRLR_KEYS.itemsPerGetVariables]: 1,
      [DEVICE_DATA_CTRLR_KEYS.bytesPerGetVariables]: 1,
    });
    expect(
      variablesRequestLimitViolation("GetVariables", { a: 1 }, 2, s)
        ?.reasonCode,
    ).toBe(REASON.tooManyElements);
  });

  it("keeps GetVariables and SetVariables limits apart", () => {
    const s = store({ [DEVICE_DATA_CTRLR_KEYS.itemsPerGetVariables]: 1 });
    expect(
      variablesRequestLimitViolation("SetVariables", {}, 5, s),
    ).toBeUndefined();
    expect(
      variablesRequestLimitViolation("GetVariables", {}, 5, s)?.reasonCode,
    ).toBe(REASON.tooManyElements);
  });

  it("allows a request of exactly the byte limit", () => {
    const request = { a: "x" };
    const bytes = new TextEncoder().encode(JSON.stringify(request)).length;
    const s = store({ [DEVICE_DATA_CTRLR_KEYS.bytesPerSetVariables]: bytes });
    expect(
      variablesRequestLimitViolation("SetVariables", request, 1, s),
    ).toBeUndefined();
    const tighter = store({
      [DEVICE_DATA_CTRLR_KEYS.bytesPerSetVariables]: bytes - 1,
    });
    expect(
      variablesRequestLimitViolation("SetVariables", request, 1, tighter)
        ?.reasonCode,
    ).toBe(REASON.tooLargeElement);
  });
});

describe("value size limits", () => {
  it("default to the schema maxima and follow the station's own keys", () => {
    expect(configurationValueSize(store())).toBe(CONFIGURATION_VALUE_MAX_SIZE);
    expect(reportingValueSize(store())).toBe(REPORTING_VALUE_MAX_SIZE);
    expect(
      configurationValueSize(
        store({ [DEVICE_DATA_CTRLR_KEYS.configurationValueSize]: 50 }),
      ),
    ).toBe(50);
    expect(
      reportingValueSize(
        store({ [DEVICE_DATA_CTRLR_KEYS.reportingValueSize]: 80 }),
      ),
    ).toBe(80);
  });
});
