// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { DataContext } from "@/data/providers/DataProvider";
import { getOcppCallCatalog } from "@ocpp-cp-simulator/core/cp/infrastructure/transport/codec/ocppCallCatalog";
import {
  createFakeChargePointService,
  flush,
  type FakeChargePointService,
} from "../../test/harness";
import ExpertCallPanel from "./ExpertCallPanel";

let root: Root | null = null;

beforeAll(() => {
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
});

afterEach(async () => {
  if (root) {
    const current = root;
    await act(async () => current.unmount());
    root = null;
  }
  document.body.innerHTML = "";
});

type PanelProps = { ocppVersion?: string; connected?: boolean };

function panel(service: FakeChargePointService, props: PanelProps) {
  return (
    <DataContext.Provider
      value={{
        mode: "remote",
        serverUrl: "http://test",
        defaultEvSettings: null,
        setDefaultEvSettings: () => {},
        chargePointService: service,
      }}
    >
      <ExpertCallPanel
        cpId="CP-1"
        ocppVersion={props.ocppVersion ?? "OCPP-1.6J"}
        connected={props.connected ?? true}
      />
    </DataContext.Provider>
  );
}

async function renderPanel(
  service: FakeChargePointService,
  props: PanelProps = {},
): Promise<HTMLElement> {
  const container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root!.render(panel(service, props)));
  return container;
}

async function rerenderPanel(
  service: FakeChargePointService,
  ocppVersion: string,
): Promise<void> {
  await act(async () => root!.render(panel(service, { ocppVersion })));
}

/** Drive a controlled field the way React's synthetic onChange expects. */
function setValue(
  field: HTMLTextAreaElement | HTMLSelectElement,
  next: string,
): void {
  const proto =
    field instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLSelectElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(field, next);
  field.dispatchEvent(
    new Event(field instanceof HTMLSelectElement ? "change" : "input", {
      bubbles: true,
    }),
  );
}

const actionSelect = (c: HTMLElement) =>
  c.querySelector<HTMLSelectElement>('select[aria-label="Action"]')!;
const payloadArea = (c: HTMLElement) =>
  c.querySelector<HTMLTextAreaElement>('textarea[aria-label="Payload"]')!;
const checkbox = (c: HTMLElement, name: string) =>
  c.querySelector<HTMLInputElement>(`input[name="${name}"]`)!;
const sendButton = (c: HTMLElement) =>
  Array.from(c.querySelectorAll("button")).find(
    (b) => b.textContent?.trim() === "Send",
  )!;

async function click(el: HTMLElement): Promise<void> {
  await act(async () => {
    el.click();
  });
  await flush();
}

async function choose(c: HTMLElement, action: string): Promise<void> {
  await act(async () => setValue(actionSelect(c), action));
}

async function type(c: HTMLElement, payload: string): Promise<void> {
  await act(async () => setValue(payloadArea(c), payload));
}

describe("ExpertCallPanel (#389)", () => {
  it("offers the version's station calls and starts each from its default payload", async () => {
    const c = await renderPanel(createFakeChargePointService());
    const catalog = getOcppCallCatalog("OCPP-1.6J")!;

    const options = Array.from(actionSelect(c).options).map((o) => o.value);
    expect(options).toEqual([...catalog.actions]);

    await choose(c, "StatusNotification");
    expect(JSON.parse(payloadArea(c).value)).toEqual(
      catalog.defaultPayload("StatusNotification"),
    );
  });

  it("sends the edited payload and shows the frame sent and the CALLRESULT", async () => {
    const sendOcppCall = vi.fn(async () => ({
      kind: "callResult" as const,
      messageId: "m1",
      sentFrame: '[2,"m1","DataTransfer",{"vendorId":"acme"}]',
      payload: { status: "Accepted" },
    }));
    const service = createFakeChargePointService({ sendOcppCall });
    const c = await renderPanel(service);

    await choose(c, "DataTransfer");
    await type(c, '{"vendorId":"acme"}');
    await click(sendButton(c));

    expect(sendOcppCall).toHaveBeenCalledWith("CP-1", {
      action: "DataTransfer",
      payload: { vendorId: "acme" },
      skipValidation: false,
      applyResponse: false,
    });
    expect(c.textContent).toContain(
      '[2,"m1","DataTransfer",{"vendorId":"acme"}]',
    );
    expect(c.textContent).toContain("CALLRESULT");
    expect(c.textContent).toContain('"status": "Accepted"');
  });

  it("shows a CALLERROR with its code and description", async () => {
    const sendOcppCall = vi.fn(async () => ({
      kind: "callError" as const,
      messageId: "m1",
      sentFrame: '[2,"m1","Heartbeat",{}]',
      errorCode: "NotImplemented",
      errorDescription: "nope",
      errorDetails: {},
    }));
    const c = await renderPanel(createFakeChargePointService({ sendOcppCall }));

    await choose(c, "Heartbeat");
    await click(sendButton(c));

    expect(c.textContent).toContain("CALLERROR NotImplemented");
    expect(c.textContent).toContain("nope");
  });

  it("blocks a schema-invalid payload until the expert skip is ticked", async () => {
    const sendOcppCall = vi.fn(async () => ({
      kind: "callResult" as const,
      messageId: "m1",
      sentFrame: "[]",
      payload: {},
    }));
    const c = await renderPanel(createFakeChargePointService({ sendOcppCall }));

    await choose(c, "Heartbeat");
    await type(c, '{"unexpected":true}');
    expect(c.textContent).toContain("failed v16 schema validation");
    expect(sendButton(c).disabled).toBe(true);

    await click(checkbox(c, "skipValidation"));
    await click(checkbox(c, "applyResponse"));
    expect(sendButton(c).disabled).toBe(false);
    await click(sendButton(c));

    expect(sendOcppCall).toHaveBeenCalledWith("CP-1", {
      action: "Heartbeat",
      payload: { unexpected: true },
      skipValidation: true,
      applyResponse: true,
    });
  });

  it("does not send JSON that is not an object, even with the skip ticked", async () => {
    const c = await renderPanel(createFakeChargePointService());
    await choose(c, "Heartbeat");
    await click(checkbox(c, "skipValidation"));
    await type(c, "{not json");
    expect(c.textContent).toContain("Payload is not valid JSON");
    expect(sendButton(c).disabled).toBe(true);
    await type(c, "[1]");
    expect(c.textContent).toContain("must be a JSON object");
    expect(sendButton(c).disabled).toBe(true);
  });

  it("shows why the call was refused", async () => {
    const sendOcppCall = vi.fn(async () => {
      throw new Error("blocked by the boot gate");
    });
    const c = await renderPanel(createFakeChargePointService({ sendOcppCall }));
    await choose(c, "Heartbeat");
    await click(sendButton(c));
    expect(c.textContent).toContain("blocked by the boot gate");
  });

  it("cannot send while disconnected", async () => {
    const c = await renderPanel(createFakeChargePointService(), {
      connected: false,
    });
    expect(sendButton(c).disabled).toBe(true);
  });

  it("starts over when the CP's OCPP version becomes known or changes", async () => {
    const service = createFakeChargePointService();
    const c = await renderPanel(service, { ocppVersion: "" });
    expect(c.textContent).toContain("OCPP version unknown");

    await rerenderPanel(service, "OCPP-2.0.1");
    expect(actionSelect(c).value).toBe("Heartbeat");
    expect(Array.from(actionSelect(c).options).map((o) => o.value)).toContain(
      "TransactionEvent",
    );
    await choose(c, "StatusNotification");

    await rerenderPanel(service, "OCPP-1.6J");
    expect(actionSelect(c).value).toBe("Heartbeat");
    expect(payloadArea(c).value).toBe("{}");
  });

  it("explains that SOAP stations have no expert calls", async () => {
    const c = await renderPanel(createFakeChargePointService(), {
      ocppVersion: "OCPP-1.6S",
    });
    expect(c.querySelector("select")).toBeNull();
    expect(c.textContent).toContain("not available over SOAP");
  });

  // ---- Form / JSON mode (#1084) -------------------------------------------

  const modeButton = (c: HTMLElement, label: "Form" | "JSON") =>
    Array.from(
      c.querySelectorAll<HTMLButtonElement>(
        '[role="group"][aria-label="Editing mode"] button',
      ),
    ).find((b) => b.textContent === label)!;
  const field = (c: HTMLElement, path: string) =>
    c.querySelector<HTMLInputElement | HTMLSelectElement>(
      `[data-path="${path}"] :is(input, select)`,
    )!;
  const button = (c: HTMLElement, label: string) =>
    c.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
  const inputValue = (
    el: HTMLInputElement | HTMLSelectElement,
    next: string,
  ) => {
    const proto =
      el instanceof HTMLSelectElement
        ? HTMLSelectElement.prototype
        : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(el, next);
    el.dispatchEvent(
      new Event(el instanceof HTMLSelectElement ? "change" : "input", {
        bubbles: true,
      }),
    );
  };
  const sentPayload = (sendOcppCall: ReturnType<typeof vi.fn>) =>
    (sendOcppCall.mock.calls.at(-1)![1] as { payload: unknown }).payload;
  const okResult = {
    kind: "callResult" as const,
    messageId: "m1",
    sentFrame: "[]",
    payload: {},
  };

  it("starts in JSON mode; the form is a second view of the same text", async () => {
    const c = await renderPanel(createFakeChargePointService());
    expect(modeButton(c, "JSON").getAttribute("aria-pressed")).toBe("true");
    expect(payloadArea(c)).not.toBeNull();
    await click(modeButton(c, "Form"));
    expect(payloadArea(c)).toBeNull();
    await click(modeButton(c, "JSON"));
    expect(payloadArea(c).value).toBe("{}");
  });

  it("1.6J: builds a StartTransaction without writing JSON and sends it", async () => {
    const sendOcppCall = vi.fn(async () => okResult);
    const c = await renderPanel(createFakeChargePointService({ sendOcppCall }));
    await choose(c, "StartTransaction");
    await click(modeButton(c, "Form"));

    await act(async () => inputValue(field(c, "idTag"), "TAG-1"));
    await act(async () => inputValue(field(c, "connectorId"), "2"));
    await act(async () => inputValue(field(c, "meterStart"), "100"));
    await click(button(c, "Add reservationId")!);
    await act(async () => inputValue(field(c, "reservationId"), "7"));

    expect(c.textContent).not.toContain("failed v16 schema validation");
    await click(sendButton(c));
    expect(sentPayload(sendOcppCall)).toMatchObject({
      idTag: "TAG-1",
      connectorId: 2,
      meterStart: 100,
      reservationId: 7,
    });
  });

  it("2.0.1: edits a nested TransactionEvent, enums included", async () => {
    const sendOcppCall = vi.fn(async () => okResult);
    const c = await renderPanel(
      createFakeChargePointService({ sendOcppCall }),
      {
        ocppVersion: "OCPP-2.0.1",
      },
    );
    await choose(c, "TransactionEvent");
    await click(modeButton(c, "Form"));

    const eventType = field(c, "eventType") as HTMLSelectElement;
    expect(Array.from(eventType.options).map((o) => o.textContent)).toEqual([
      "Ended",
      "Started",
      "Updated",
    ]);
    await act(async () => inputValue(eventType, "1"));
    await act(async () =>
      inputValue(field(c, "transactionInfo.transactionId"), "tx-9"),
    );
    await click(button(c, "Add offline")!);
    await click(field(c, "offline"));
    // An optional nested array is added with its smallest valid item.
    await click(button(c, "Add meterValue")!);
    await click(modeButton(c, "JSON"));
    const body = JSON.parse(payloadArea(c).value);
    expect(body.eventType).toBe("Started");
    expect(body.transactionInfo.transactionId).toBe("tx-9");
    expect(body.offline).toBe(true);
    expect(Array.isArray(body.meterValue)).toBe(true);
    await click(sendButton(c));
    expect(sentPayload(sendOcppCall)).toMatchObject({
      eventType: "Started",
      offline: true,
    });
  });

  it("2.1: adds and removes items of a nested array", async () => {
    const c = await renderPanel(createFakeChargePointService(), {
      ocppVersion: "OCPP-2.1",
    });
    await choose(c, "BatterySwap");
    await click(modeButton(c, "Form"));
    expect(button(c, "Add an item to batteryData")).not.toBeNull();
    await click(modeButton(c, "JSON"));
    const before = JSON.parse(payloadArea(c).value).batteryData.length;
    await click(modeButton(c, "Form"));
    await click(button(c, "Add an item to batteryData")!);
    await click(button(c, "Add an item to batteryData")!);
    await click(modeButton(c, "JSON"));
    expect(JSON.parse(payloadArea(c).value).batteryData).toHaveLength(
      before + 2,
    );
    await click(modeButton(c, "Form"));
    await click(button(c, "Remove batteryData[0]")!);
    await click(modeButton(c, "JSON"));
    expect(JSON.parse(payloadArea(c).value).batteryData).toHaveLength(
      before + 1,
    );
  });

  it("switching modes never rewrites the text, however odd it is", async () => {
    const c = await renderPanel(createFakeChargePointService());
    await choose(c, "StatusNotification");
    const odd =
      '{"connectorId":"one","errorCode":"Nope","status":"Available",' +
      '"customData":{"vendorId":"x"},"extra":[1,2],   "info":null}';
    await type(c, odd);
    await click(modeButton(c, "Form"));
    await click(modeButton(c, "JSON"));
    expect(payloadArea(c).value).toBe(odd);
  });

  it("keeps unknown fields and deliberately invalid values through a form edit, and shows them read-only", async () => {
    const sendOcppCall = vi.fn(async () => okResult);
    const c = await renderPanel(createFakeChargePointService({ sendOcppCall }));
    await choose(c, "StatusNotification");
    await type(
      c,
      JSON.stringify({
        connectorId: "one",
        errorCode: "Nope",
        status: "Available",
        extra: { keep: [1, 2] },
      }),
    );
    await click(modeButton(c, "Form"));

    // connectorId is a string where the schema wants an integer; errorCode is
    // outside the enum: both read-only with the reason, no control.
    const connector = c.querySelector('[data-path="connectorId"]')!;
    expect(connector.querySelector("input, select")).toBeNull();
    expect(connector.textContent).toContain("expected number, found string");
    expect(c.querySelector('[data-path="errorCode"]')!.textContent).toContain(
      "not one of the allowed values",
    );
    expect(c.querySelector('[data-path="extra"]')!.textContent).toContain(
      "Not in the schema",
    );

    await click(button(c, "Add info")!);
    await act(async () => inputValue(field(c, "info"), "hello"));

    await click(modeButton(c, "JSON"));
    expect(JSON.parse(payloadArea(c).value)).toEqual({
      connectorId: "one",
      errorCode: "Nope",
      status: "Available",
      extra: { keep: [1, 2] },
      info: "hello",
    });
    // Still schema-invalid: sending needs the explicit skip, then goes as is.
    expect(sendButton(c).disabled).toBe(true);
    await click(checkbox(c, "skipValidation"));
    await click(sendButton(c));
    expect(sendOcppCall).toHaveBeenCalledWith(
      "CP-1",
      expect.objectContaining({ skipValidation: true }),
    );
    expect(sentPayload(sendOcppCall)).toMatchObject({
      extra: { keep: [1, 2] },
    });
  });

  it("tells absent from empty: an empty string stays, Remove leaves the field out", async () => {
    const c = await renderPanel(createFakeChargePointService());
    await choose(c, "StatusNotification");
    await click(modeButton(c, "Form"));
    await click(button(c, "Add info")!);
    await click(modeButton(c, "JSON"));
    expect(JSON.parse(payloadArea(c).value).info).toBe("");
    await click(modeButton(c, "Form"));
    await click(button(c, "Remove info")!);
    await click(modeButton(c, "JSON"));
    expect(JSON.parse(payloadArea(c).value)).not.toHaveProperty("info");
  });

  it("shows the validator's message next to the field", async () => {
    const c = await renderPanel(createFakeChargePointService());
    await choose(c, "StatusNotification");
    await click(modeButton(c, "Form"));
    await act(async () => inputValue(field(c, "connectorId"), "2.5"));
    expect(c.querySelector('[data-path="connectorId"]')!.textContent).toContain(
      "has the wrong type",
    );
  });

  it("a half-typed number does not touch the payload", async () => {
    const c = await renderPanel(createFakeChargePointService());
    await choose(c, "StatusNotification");
    await click(modeButton(c, "Form"));
    await act(async () => inputValue(field(c, "connectorId"), "4"));
    await act(async () => inputValue(field(c, "connectorId"), "4x"));
    expect(c.textContent).toContain("Not a number");
    await click(modeButton(c, "JSON"));
    expect(JSON.parse(payloadArea(c).value).connectorId).toBe(4);
  });

  it("disables the form, explains why and leaves the text alone when the JSON does not parse", async () => {
    const c = await renderPanel(createFakeChargePointService());
    await choose(c, "StatusNotification");
    await type(c, "{not json");
    await click(modeButton(c, "Form"));
    expect(c.querySelector('[data-testid="expert-form"]')).toBeNull();
    expect(c.textContent).toContain("form is unavailable");
    expect(c.textContent).toContain("Payload is not valid JSON");
    expect(sendButton(c).disabled).toBe(true);
    await click(modeButton(c, "JSON"));
    expect(payloadArea(c).value).toBe("{not json");

    await type(c, "[1]");
    await click(modeButton(c, "Form"));
    expect(c.textContent).toContain("not a JSON object");
  });

  it("keeps skipValidation and applyResponse across modes", async () => {
    const sendOcppCall = vi.fn(async () => okResult);
    const c = await renderPanel(createFakeChargePointService({ sendOcppCall }));
    await choose(c, "Heartbeat");
    await click(checkbox(c, "skipValidation"));
    await click(checkbox(c, "applyResponse"));
    await click(modeButton(c, "Form"));
    expect(checkbox(c, "skipValidation").checked).toBe(true);
    await click(sendButton(c));
    expect(sendOcppCall).toHaveBeenCalledWith("CP-1", {
      action: "Heartbeat",
      payload: {},
      skipValidation: true,
      applyResponse: true,
    });
  });

  it("changing the action in form mode loads that action's default form", async () => {
    const c = await renderPanel(createFakeChargePointService());
    await click(modeButton(c, "Form"));
    await choose(c, "StatusNotification");
    expect(field(c, "connectorId")).not.toBeNull();
    expect(modeButton(c, "Form").getAttribute("aria-pressed")).toBe("true");
  });

  it("a removed required field shows as missing and can be added back", async () => {
    const c = await renderPanel(createFakeChargePointService());
    await choose(c, "StartTransaction");
    await click(modeButton(c, "Form"));
    await click(button(c, "Remove idTag")!);
    expect(c.querySelector('[data-path="idTag"]')!.textContent).toContain(
      "Required, but not set",
    );
    expect(c.textContent).toContain("idTag");
    await click(button(c, "Add idTag")!);
    expect(field(c, "idTag")).not.toBeNull();
  });
});
