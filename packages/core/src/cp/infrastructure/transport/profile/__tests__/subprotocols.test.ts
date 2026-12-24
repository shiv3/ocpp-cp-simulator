import { describe, expect, it } from "vitest";

import {
  OCPP_WEBSOCKET_PROTOCOL_16,
  OCPP_WEBSOCKET_PROTOCOL_201,
  OCPP_WEBSOCKET_PROTOCOL_21,
  checkSelectedSubprotocol,
  ocppVersionToSubprotocol,
  subprotocolForVersion,
} from "../subprotocols";

describe("checkSelectedSubprotocol (#1061)", () => {
  it("accepts a selection that was offered", () => {
    expect(checkSelectedSubprotocol(["ocpp1.6"], "ocpp1.6")).toEqual({
      kind: "matched",
    });
    expect(
      checkSelectedSubprotocol(["ocpp2.1", "ocpp2.0.1"], "ocpp2.0.1"),
    ).toEqual({ kind: "matched" });
  });

  it("reports an absent selection", () => {
    const result = checkSelectedSubprotocol(["ocpp1.6"], "");
    expect(result.kind).toBe("missing");
    expect("message" in result && result.message).toContain("ocpp1.6");
  });

  it("reports a selection that was not offered, case-sensitively", () => {
    const other = checkSelectedSubprotocol(["ocpp1.6"], "ocpp2.0.1");
    expect(other.kind).toBe("mismatch");
    expect("message" in other && other.message).toContain('"ocpp2.0.1"');
    expect(checkSelectedSubprotocol(["ocpp1.6"], "OCPP1.6").kind).toBe(
      "mismatch",
    );
  });

  it("expects no selection when nothing was offered", () => {
    expect(checkSelectedSubprotocol([], "")).toEqual({ kind: "none-offered" });
  });
});

// OCPP-J §3.1.2 / Part 4 §3.1.2: the subprotocol names are ocpp1.6, ocpp2.0.1
// and ocpp2.1.
describe("subprotocol names", () => {
  it("maps each supported OCPP version to its WebSocket subprotocol", () => {
    expect(subprotocolForVersion("OCPP-1.6J")).toBe("ocpp1.6");
    expect(subprotocolForVersion("OCPP-2.0.1")).toBe("ocpp2.0.1");
    expect(subprotocolForVersion("OCPP-2.1")).toBe("ocpp2.1");
  });

  it("offers the 1.6 subprotocol for the SOAP and legacy versions", () => {
    expect(subprotocolForVersion("OCPP-1.6S")).toBe("ocpp1.6");
  });

  it("parses a raw version string, falling back to 1.6 for an unknown one", () => {
    expect(ocppVersionToSubprotocol("OCPP-2.1")).toBe("ocpp2.1");
    expect(ocppVersionToSubprotocol("OCPP-2.0.1")).toBe("ocpp2.0.1");
    expect(ocppVersionToSubprotocol("garbage")).toBe("ocpp1.6");
  });

  it("exports the constants under those names", () => {
    expect(OCPP_WEBSOCKET_PROTOCOL_16).toBe("ocpp1.6");
    expect(OCPP_WEBSOCKET_PROTOCOL_201).toBe("ocpp2.0.1");
    expect(OCPP_WEBSOCKET_PROTOCOL_21).toBe("ocpp2.1");
  });
});
