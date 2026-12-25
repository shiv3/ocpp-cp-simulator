// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Local mode in a second tab: the tab that does not own the stations opens no
 * database, builds no station, and says so; "Check again" takes ownership once
 * the other tab is gone.
 */

const sqlite = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock("../sqlite/SqlJsDatabase", () => ({
  SqlJsDatabase: { create: sqlite.create },
}));
vi.mock("../../lib/toast", () => ({ notify: { error: vi.fn() } }));

const ownership = vi.hoisted(() => ({
  next: "other-tab" as "other-tab" | "owner",
  released: vi.fn(),
}));
vi.mock("./localModeLock", () => ({
  acquireLocalModeOwnership: () =>
    Promise.resolve(
      ownership.next === "owner"
        ? { status: "owner", release: ownership.released }
        : { status: "other-tab" },
    ),
}));

import { DataProvider } from "./DataProvider";

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  (
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  sqlite.create.mockReset();
  ownership.released.mockReset();
  ownership.next = "other-tab";
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

async function mountLocal() {
  await act(async () => {
    root.render(
      <DataProvider modeOverride="local">
        <div data-testid="console" />
      </DataProvider>,
    );
  });
  await settle();
}

describe("DataProvider in a second tab", () => {
  it("says the simulator is open in another tab, opens no database and renders no console", async () => {
    await mountLocal();
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      "The simulator is open in another tab",
    );
    expect(container.querySelector('[data-testid="console"]')).toBeNull();
    expect(sqlite.create).not.toHaveBeenCalled();
  });

  it("Check again takes ownership once the other tab has gone", async () => {
    sqlite.create.mockResolvedValue({ close: vi.fn() });
    await mountLocal();
    ownership.next = "owner";
    const retry = container.querySelector("button") as HTMLButtonElement;
    await act(async () => retry.click());
    await settle();
    expect(sqlite.create).toHaveBeenCalledTimes(1);
    expect(container.querySelector('[data-testid="console"]')).not.toBeNull();
  });

  it("flushes the database before the lock goes, and releases even if the flush fails", async () => {
    ownership.next = "owner";
    const order: string[] = [];
    ownership.released.mockImplementation(() => order.push("release"));
    sqlite.create.mockResolvedValue({
      flush: async () => {
        order.push("flush");
      },
      close: () => order.push("close"),
    });
    await mountLocal();
    await act(async () => root.unmount());
    await settle();
    expect(order).toEqual(["flush", "close", "release"]);

    root = createRoot(container);
    order.length = 0;
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    sqlite.create.mockResolvedValue({
      flush: () => Promise.reject(new Error("quota")),
      close: () => order.push("close"),
    });
    await mountLocal();
    await act(async () => root.unmount());
    await settle();
    expect(order).toEqual(["close", "release"]);
    root = createRoot(container);
  });

  it("the owner releases the lock when the provider goes away", async () => {
    ownership.next = "owner";
    sqlite.create.mockResolvedValue({ close: vi.fn() });
    await mountLocal();
    await act(async () => root.unmount());
    expect(ownership.released).toHaveBeenCalled();
    root = createRoot(container);
  });
});
