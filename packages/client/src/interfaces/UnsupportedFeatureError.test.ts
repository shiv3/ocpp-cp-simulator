import { describe, expect, it } from "vitest";
import {
  BROWSER_AUTO_TRAFFIC_UNSUPPORTED_MESSAGE,
  BROWSER_FLEET_TEMPLATES_UNSUPPORTED_MESSAGE,
  BROWSER_LABELS_UNSUPPORTED_MESSAGE,
  BROWSER_SCENARIO_FILE_UNSUPPORTED_MESSAGE,
  BROWSER_TLS_UNSUPPORTED_MESSAGE,
  UnsupportedFeatureError,
} from "./UnsupportedFeatureError";

describe("UnsupportedFeatureError", () => {
  it("is an Error with a stable name and the code it was built with", () => {
    const error = new UnsupportedFeatureError(
      "browser_tls_unsupported",
      BROWSER_TLS_UNSUPPORTED_MESSAGE,
    );
    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe("UnsupportedFeatureError");
    expect(error.code).toBe("browser_tls_unsupported");
    expect(error.message).toBe(BROWSER_TLS_UNSUPPORTED_MESSAGE);
  });
  it("each browser message tells the user where the feature does work", () => {
    expect(BROWSER_TLS_UNSUPPORTED_MESSAGE).toMatch(/CLI|daemon/);
    expect(BROWSER_SCENARIO_FILE_UNSUPPORTED_MESSAGE).toMatch(/CLI|daemon/);
    expect(BROWSER_AUTO_TRAFFIC_UNSUPPORTED_MESSAGE).toMatch(/CLI|daemon/);
    expect(BROWSER_LABELS_UNSUPPORTED_MESSAGE).toMatch(/daemon/);
    expect(BROWSER_FLEET_TEMPLATES_UNSUPPORTED_MESSAGE).toMatch(/daemon/);
  });
});
