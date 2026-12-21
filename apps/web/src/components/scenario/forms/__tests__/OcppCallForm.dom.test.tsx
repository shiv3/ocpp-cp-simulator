// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import OcppCallForm from "../OcppCallForm";

let root: Root | null = null;

beforeAll(() => {
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
});

afterEach(async () => {
  const current = root;
  if (current) await act(async () => current.unmount());
  root = null;
  document.body.replaceChildren();
});

async function render(
  payload: unknown,
  extra: Record<string, unknown> = {},
  onChange: (value: Record<string, unknown>) => void = () => undefined,
): Promise<HTMLElement> {
  const container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () =>
    root!.render(
      <OcppCallForm
        value={{ label: "Call", action: "Heartbeat", payload, ...extra }}
        onChange={onChange}
      />,
    ),
  );
  return container;
}

async function typeInto(input: HTMLInputElement, text: string) {
  const setter = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    "value",
  )!.set!;
  await act(async () => {
    setter.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("OcppCallForm (#389)", () => {
  it.each([
    ["an array", []],
    ["null", null],
    ["unparsed text", '{"a":'],
  ])("flags %s as a payload and keeps the text", async (_label, payload) => {
    const c = await render(payload);
    expect(c.querySelector('[role="alert"]')?.textContent).toContain(
      "must be a JSON object",
    );
    const text = c.querySelector("textarea")!.value;
    expect(text).toBe(
      typeof payload === "string" ? payload : JSON.stringify(payload),
    );
  });

  it("raises no error for an object payload", async () => {
    const c = await render({});
    expect(c.querySelector('[role="alert"]')).toBeNull();
  });

  it("shows withinMs and edits it (schema 1.14)", async () => {
    const changes: Array<Record<string, unknown>> = [];
    const c = await render({}, { withinMs: 250 }, (v) => changes.push(v));
    const input = c.querySelector<HTMLInputElement>('input[type="number"]')!;
    expect(input.value).toBe("250");
    await typeInto(input, "400");
    expect(changes.at(-1)).toMatchObject({
      withinMs: 400,
      action: "Heartbeat",
    });
    await typeInto(input, "");
    expect(changes.at(-1)).toHaveProperty("withinMs", undefined);
  });

  it.each([["fast"], [-5]])(
    "flags an invalid withinMs %j instead of hiding it",
    async (withinMs) => {
      const c = await render({}, { withinMs });
      expect(c.querySelector('[role="alert"]')?.textContent).toContain(
        "not a non-negative number",
      );
    },
  );

  it("shows no withinMs error for a valid or absent bound", async () => {
    expect(
      (await render({}, { withinMs: 0 })).querySelector('[role="alert"]'),
    ).toBeNull();
    expect((await render({})).querySelector('[role="alert"]')).toBeNull();
  });

  it("leaves withinMs empty when the node has none", async () => {
    const c = await render({});
    expect(
      c.querySelector<HTMLInputElement>('input[type="number"]')!.value,
    ).toBe("");
  });
});
