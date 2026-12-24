// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { StorageReadError } from "../sqlite/persistenceErrors";
import type { SqlJsDatabaseOptions } from "../sqlite/SqlJsDatabase";

/**
 * Local mode: a database that cannot be opened (or saved) is told to the user
 * through the toast API, in the UI language, rather than only in the console.
 */

const sqlite = vi.hoisted(() => ({
  create: null as null | ((options: SqlJsDatabaseOptions) => Promise<never>),
}));

vi.mock("../sqlite/SqlJsDatabase", () => ({
  SqlJsDatabase: {
    create: (options: SqlJsDatabaseOptions) => sqlite.create!(options),
  },
}));

const notifyError = vi.hoisted(() => vi.fn());
vi.mock("../../lib/toast", () => ({
  notify: { error: notifyError },
}));

import { DataProvider } from "./DataProvider";

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  (
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  vi.spyOn(console, "error").mockImplementation(() => {});
  notifyError.mockClear();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
});

async function mountLocal() {
  await act(async () => {
    root.render(
      <DataProvider modeOverride="local">
        <div />
      </DataProvider>,
    );
  });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
}

describe("DataProvider local storage errors", () => {
  it("tells the user the saved data could not be read and was left unchanged", async () => {
    sqlite.create = () =>
      Promise.reject(new StorageReadError(new Error("UnknownError")));
    await mountLocal();

    expect(notifyError).toHaveBeenCalledTimes(1);
    const [message, opts] = notifyError.mock.calls[0];
    expect(message).toBe(
      "The saved local data could not be read. It was left unchanged; reload the page to try again.",
    );
    expect(opts).toMatchObject({
      id: "storage:open",
      description: "Changes made now are not saved.",
    });
  });

  it("uses the generic message when the database fails to open for another reason", async () => {
    sqlite.create = () => Promise.reject(new Error("wasm fetch failed"));
    await mountLocal();

    expect(notifyError).toHaveBeenCalledTimes(1);
    expect(notifyError.mock.calls[0][0]).toBe(
      "The local database could not be opened.",
    );
  });

  it("reports a failed background save with its reason", async () => {
    let reportPersistError: ((err: unknown) => void) | undefined;
    sqlite.create = (options) => {
      reportPersistError = options.onPersistError;
      return new Promise<never>(() => {});
    };
    await mountLocal();
    expect(reportPersistError).toBeTypeOf("function");

    reportPersistError!(new Error("QuotaExceededError"));
    expect(notifyError).toHaveBeenCalledWith(
      "Saving the local data failed. Recent changes may be lost when the page closes.",
      expect.objectContaining({
        id: "storage:save",
        description: "QuotaExceededError",
      }),
    );
  });
});
