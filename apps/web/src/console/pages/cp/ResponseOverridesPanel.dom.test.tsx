// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { DataContext } from "@/data/providers/DataProvider";
import { LogLevel, LogType } from "@ocpp-cp-simulator/core/cp/shared/Logger";
import {
  createFakeChargePointService,
  pushEvent,
  type FakeChargePointService,
} from "../../test/harness";
import ResponseOverridesPanel from "./ResponseOverridesPanel";

afterEach(() => cleanup());

function makeService(): FakeChargePointService {
  return createFakeChargePointService({
    setResponseOverride: vi.fn(async (_id, request) => ({
      action: request.action,
      mode: request.mode ?? "status",
    })),
    clearResponseOverrides: vi.fn(async () => 1),
  });
}

function renderPanel(
  service: FakeChargePointService,
  {
    ocppVersion = "OCPP-1.6J",
    mode = "remote",
  }: { ocppVersion?: string; mode?: "local" | "remote" } = {},
) {
  return render(
    <DataContext.Provider
      value={{
        mode,
        serverUrl: mode === "remote" ? "http://test" : "",
        defaultEvSettings: null,
        setDefaultEvSettings: () => {},
        chargePointService: service,
      }}
    >
      <ResponseOverridesPanel cpId="CP-1" ocppVersion={ocppVersion} />
    </DataContext.Provider>,
  );
}

const actionSelect = () => screen.getByRole("combobox", { name: "Action" });
const answerButton = (name: string) =>
  within(screen.getByRole("group", { name: "Answer" })).getByRole("button", {
    name,
  });
const armedRows = () => screen.queryAllByTestId("armed-override-row");

describe("ResponseOverridesPanel (NEED-02)", () => {
  it("arms a status answer for the next RemoteStartTransaction and lists it", async () => {
    const user = userEvent.setup();
    const service = makeService();
    renderPanel(service);

    await user.selectOptions(actionSelect(), "RemoteStartTransaction");
    expect(answerButton("Status")).toHaveAttribute("aria-pressed", "true");
    await user.selectOptions(
      screen.getByRole("combobox", { name: "Status" }),
      "Rejected",
    );
    await user.click(screen.getByRole("button", { name: "Arm" }));

    expect(service.setResponseOverride).toHaveBeenCalledWith("CP-1", {
      action: "RemoteStartTransaction",
      mode: "status",
      status: "Rejected",
    });
    expect(screen.getByRole("status")).toHaveTextContent(
      "Armed for RemoteStartTransaction.",
    );
    const [row] = armedRows();
    expect(row).toHaveTextContent("RemoteStartTransaction");
    expect(row).toHaveTextContent("Rejected");
    expect(row).toHaveTextContent("1 use left");
  });

  it("is driven by the keyboard: a CALLERROR for the next 3 calls, submitted with Enter", async () => {
    const user = userEvent.setup();
    const service = makeService();
    renderPanel(service);

    answerButton("CALLERROR").focus();
    await user.keyboard("{Enter}");
    expect(answerButton("CALLERROR")).toHaveAttribute("aria-pressed", "true");
    const repeat = within(screen.getByRole("group", { name: "Applies to" }));
    repeat.getByRole("button", { name: "Next N calls" }).focus();
    await user.keyboard(" ");
    const times = screen.getByRole("spinbutton", { name: "Calls" });
    await user.clear(times);
    await user.type(times, "3");
    const code = screen.getByRole("combobox", { name: "Error code" });
    await user.clear(code);
    await user.type(code, "InternalError{Enter}");

    expect(service.setResponseOverride).toHaveBeenCalledWith("CP-1", {
      action: "CancelReservation",
      mode: "callError",
      errorCode: "InternalError",
      times: 3,
    });
    expect(armedRows()[0]).toHaveTextContent("3 uses left");
  });

  it("prefills the CALLRESULT payload from the action's schema default", async () => {
    const user = userEvent.setup();
    renderPanel(makeService());

    await user.selectOptions(actionSelect(), "GetLocalListVersion");
    // Its response has no status field: the status answer is not offered.
    expect(answerButton("Status")).toBeDisabled();
    expect(answerButton("CALLRESULT payload")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    const payload = screen.getByRole("textbox", { name: "CALLRESULT payload" });
    expect(JSON.parse((payload as HTMLTextAreaElement).value)).toEqual({
      listVersion: 0,
    });

    await user.clear(payload);
    await user.type(payload, "nope");
    expect(screen.getByRole("alert")).toHaveTextContent("not valid JSON");
    await user.click(
      screen.getByRole("button", { name: "Reset to schema default" }),
    );
    expect(JSON.parse((payload as HTMLTextAreaElement).value)).toEqual({
      listVersion: 0,
    });
  });

  it("refuses a delay over the RPC's 25000 ms limit", async () => {
    const user = userEvent.setup();
    renderPanel(makeService());

    await user.click(answerButton("Normal answer, late"));
    expect(screen.getByRole("alert")).toHaveTextContent("needs a delay");
    const delay = screen.getByRole("spinbutton", { name: "Delay (ms)" });
    await user.type(delay, "30000");
    expect(screen.getByRole("alert")).toHaveTextContent("from 0 to 25000");
    expect(screen.getByRole("button", { name: "Arm" })).toBeDisabled();
    await user.clear(delay);
    await user.type(delay, "25000");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("button", { name: "Arm" })).toBeEnabled();
  });

  it("removes one, counts uses from the log and empties on disconnect", async () => {
    const user = userEvent.setup();
    const service = makeService();
    renderPanel(service);

    await user.selectOptions(actionSelect(), "Reset");
    await user.click(answerButton("No answer"));
    await user.click(
      screen.getByRole("button", { name: "Every call until cleared" }),
    );
    await user.click(screen.getByRole("button", { name: "Arm" }));
    await user.selectOptions(actionSelect(), "ClearCache");
    await user.click(screen.getByRole("button", { name: "Next N calls" }));
    await user.click(screen.getByRole("button", { name: "Arm" }));
    expect(armedRows().map((r) => r.textContent)).toEqual([
      expect.stringContaining("2 uses left"),
      expect.stringContaining("until cleared"),
    ]);

    const log = (message: string) =>
      pushEvent(service, "CP-1", {
        type: "log",
        entry: {
          timestamp: new Date(),
          level: LogLevel.INFO,
          type: LogType.OCPP,
          message,
        },
      });
    await log('Response override: ClearCache → { status: "Rejected" }');
    expect(armedRows()[0]).toHaveTextContent("1 use left");
    await log('Response override: ClearCache → { status: "Rejected" }');
    expect(armedRows()).toHaveLength(1);

    await user.click(
      screen.getByRole("button", { name: "Remove the override for Reset" }),
    );
    expect(service.clearResponseOverrides).toHaveBeenCalledWith(
      "CP-1",
      "Reset",
    );
    expect(armedRows()).toHaveLength(0);

    await user.click(screen.getByRole("button", { name: "Arm" }));
    expect(armedRows()).toHaveLength(1);
    await pushEvent(service, "CP-1", {
      type: "disconnected",
      code: 1006,
      reason: "",
    });
    expect(armedRows()).toHaveLength(0);
  });

  it("clears all through the service and keeps the list across a remount (tab switch)", async () => {
    const user = userEvent.setup();
    const service = makeService();
    const first = renderPanel(service, { mode: "local" });
    await user.click(screen.getByRole("button", { name: "Arm" }));
    first.unmount();

    renderPanel(service, { mode: "local" });
    expect(armedRows()).toHaveLength(1);
    await user.click(screen.getByRole("button", { name: "Clear all" }));
    expect(service.clearResponseOverrides).toHaveBeenCalledWith("CP-1");
    expect(screen.getByRole("status")).toHaveTextContent("Cleared 1 override.");
    expect(armedRows()).toHaveLength(0);
  });

  it("shows the service's refusal", async () => {
    const user = userEvent.setup();
    const service = makeService();
    vi.mocked(service.setResponseOverride).mockRejectedValueOnce(
      new Error("invalid_params: delayMs"),
    );
    renderPanel(service);
    await user.click(screen.getByRole("button", { name: "Arm" }));
    expect(screen.getByRole("alert")).toHaveTextContent(
      "invalid_params: delayMs",
    );
    expect(armedRows()).toHaveLength(0);
  });

  it("uses the 2.0.1 action names", async () => {
    renderPanel(makeService(), { ocppVersion: "OCPP-2.0.1" });
    const options = within(actionSelect())
      .getAllByRole("option")
      .map((o) => o.textContent);
    expect(options).toContain("RequestStartTransaction");
    expect(options).not.toContain("RemoteStartTransaction");
  });

  it("says SOAP versions are not supported", () => {
    renderPanel(makeService(), { ocppVersion: "OCPP-1.6S" });
    expect(screen.getByText("Not available for SOAP")).toBeInTheDocument();
    expect(screen.queryByRole("form")).toBeNull();
  });
});
