import { describe, expect, it, vi } from "vitest";
import { GetConfigurationHandler } from "../GetConfigurationHandler";
import { DataTransferHandler } from "../DataTransferHandler";
import type { HandlerContext } from "../../MessageHandlerRegistry";

const logger = { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() };

function configCtx(opts: {
  known: unknown[];
  unknown?: string[];
  hidden?: string[];
  readOnlyHost?: string[];
}): HandlerContext {
  const readRedacted = vi.fn(() => ({
    known: opts.known,
    unknown: [...(opts.unknown ?? [])],
  }));
  return {
    logger,
    chargePoint: {
      configuration: {
        readRedacted,
        changeInterceptors: {
          isReadOnlyOnThisHost: (n: string) =>
            (opts.readOnlyHost ?? []).includes(n),
        },
      },
      certificateQuirks: { hiddenConfigurationKeys: opts.hidden },
    },
  } as unknown as HandlerContext;
}

const entry = (
  name: string,
  type: string,
  value: unknown,
  readonly = false,
) => ({ key: { name, type, readonly }, value });

describe("GetConfigurationHandler (1.6 §5.8)", () => {
  it("omits unknownKey when every requested key is known", () => {
    const res = new GetConfigurationHandler().handle(
      { key: ["A"] },
      configCtx({ known: [entry("A", "string", "x")] }),
    );
    expect(res).toEqual({
      configurationKey: [{ key: "A", readonly: false, value: "x" }],
    });
    expect("unknownKey" in res).toBe(false);
  });

  it("reports unknown keys in unknownKey", () => {
    const res = new GetConfigurationHandler().handle(
      { key: ["Nope"] },
      configCtx({ known: [], unknown: ["Nope"] }),
    );
    expect(res.configurationKey).toEqual([]);
    expect(res.unknownKey).toEqual(["Nope"]);
  });

  it("asks the store for all keys when no key list is given", () => {
    const ctx = configCtx({ known: [] });
    new GetConfigurationHandler().handle({}, ctx);
    expect(ctx.chargePoint.configuration.readRedacted).toHaveBeenCalledWith([]);
  });

  it("serialises values as strings (boolean, integer, array as CSV)", () => {
    const res = new GetConfigurationHandler().handle(
      {},
      configCtx({
        known: [
          entry("B", "boolean", false),
          entry("I", "integer", 0),
          entry("L", "array", ["Core", "Reservation"]),
        ],
      }),
    );
    expect(res.configurationKey?.map((c) => c.value)).toEqual([
      "false",
      "0",
      "Core,Reservation",
    ]);
  });

  it("marks keys read-only when the key or the host says so", () => {
    const res = new GetConfigurationHandler().handle(
      {},
      configCtx({
        known: [
          entry("Ro", "string", "a", true),
          entry("HostRo", "string", "b"),
          entry("Rw", "string", "c"),
        ],
        readOnlyHost: ["HostRo"],
      }),
    );
    expect(res.configurationKey?.map((c) => c.readonly)).toEqual([
      true,
      true,
      false,
    ]);
  });

  it("hides quirk-listed keys and reports them as unknown", () => {
    const res = new GetConfigurationHandler().handle(
      {},
      configCtx({
        known: [entry("Secret", "string", "s"), entry("Open", "string", "o")],
        unknown: ["Missing"],
        hidden: ["Secret"],
      }),
    );
    expect(res.configurationKey?.map((c) => c.key)).toEqual(["Open"]);
    expect(res.unknownKey).toEqual(["Missing", "Secret"]);
  });
});

describe("DataTransferHandler (1.6 §4.3, §5.6)", () => {
  const ctx = { logger } as unknown as HandlerContext;

  it("answers UnknownVendorId for an unregistered vendor", () => {
    expect(new DataTransferHandler().handle({ vendorId: "v" }, ctx)).toEqual({
      status: "UnknownVendorId",
    });
  });

  it("answers UnknownMessageId when the responder returns null", () => {
    const h = new DataTransferHandler();
    h.registerVendor("v", { handle: () => null });
    expect(h.handle({ vendorId: "v", messageId: "m" }, ctx)).toEqual({
      status: "UnknownMessageId",
    });
  });

  it("passes messageId and data to the responder and returns its result verbatim", () => {
    const h = new DataTransferHandler();
    const handle = vi.fn(() => ({ status: "Accepted", data: "ok" }) as const);
    h.registerVendor("v", { handle });
    expect(h.handle({ vendorId: "v", messageId: "m", data: "d" }, ctx)).toEqual(
      { status: "Accepted", data: "ok" },
    );
    expect(handle).toHaveBeenCalledWith("m", "d");
  });

  it("unregisterVendor restores UnknownVendorId; registrations are per instance", () => {
    const a = new DataTransferHandler();
    const b = new DataTransferHandler();
    a.registerVendor("v", { handle: () => ({ status: "Accepted" }) });
    expect(b.handle({ vendorId: "v" }, ctx).status).toBe("UnknownVendorId");
    a.unregisterVendor("v");
    expect(a.handle({ vendorId: "v" }, ctx).status).toBe("UnknownVendorId");
  });
});
