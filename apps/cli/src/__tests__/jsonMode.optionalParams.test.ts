import { describe, it, expect, vi } from "vitest";
import { handleJsonCommand } from "../jsonMode";
import type { ChargePointService } from "@ocpp-cp-simulator/client/interfaces/ChargePointService";
import type { FacadeSingleCpTarget } from "../singleCpTarget";

const CP_ID = "bootstrap-cp";

// JSON Lines runs on the daemon's registry service; these stand-ins give it
// the methods that service adds to the port.
function facadeTarget(service: Record<string, unknown>): FacadeSingleCpTarget {
  return {
    chargePointService: service as unknown as ChargePointService,
    cpId: CP_ID,
  };
}

// The CP-command parameters JSON Lines used to require or drop, while the
// daemon (facadeCpCommands.ts) and docs/concepts/control-plane.md take them.
describe("JSON Lines optional CP-command parameters", () => {
  it("start_transaction without tagId draws one from the idTag pool (#299)", async () => {
    const startTransaction = vi.fn().mockResolvedValue(undefined);
    const resolveIdTag = vi.fn().mockReturnValue("POOL-1");
    await handleJsonCommand(facadeTarget({ startTransaction, resolveIdTag }), {
      command: "start_transaction",
      params: { connector: 2 },
    });
    expect(resolveIdTag).toHaveBeenCalledWith(CP_ID, undefined, 2);
    expect(startTransaction).toHaveBeenCalledWith(
      CP_ID,
      2,
      "POOL-1",
      expect.any(Object),
    );
  });

  it("start_transaction keeps an explicit tagId", async () => {
    const startTransaction = vi.fn().mockResolvedValue(undefined);
    const resolveIdTag = vi.fn();
    await handleJsonCommand(facadeTarget({ startTransaction, resolveIdTag }), {
      command: "start_transaction",
      params: { connector: 1, tagId: "TAG" },
    });
    expect(resolveIdTag).not.toHaveBeenCalled();
    expect(startTransaction).toHaveBeenCalledWith(
      CP_ID,
      1,
      "TAG",
      expect.any(Object),
    );
  });

  it("authorize without tagId draws one from the idTag pool (#299)", async () => {
    const authorize = vi.fn().mockResolvedValue(undefined);
    const resolveIdTag = vi.fn().mockReturnValue("POOL-2");
    await handleJsonCommand(facadeTarget({ authorize, resolveIdTag }), {
      command: "authorize",
      params: {},
    });
    expect(authorize).toHaveBeenCalledWith(CP_ID, "POOL-2", undefined);
  });

  it("still refuses an empty tagId", async () => {
    const authorize = vi.fn();
    await expect(
      handleJsonCommand(facadeTarget({ authorize, resolveIdTag: vi.fn() }), {
        command: "authorize",
        params: { tagId: "" },
      }),
    ).rejects.toThrow(/tagId/);
    expect(authorize).not.toHaveBeenCalled();
  });

  it("run_scenario forwards strict and awaitArmed", async () => {
    const runScenario = vi.fn().mockResolvedValue(undefined);
    await handleJsonCommand(facadeTarget({ runScenario }), {
      command: "run_scenario",
      params: { connector: 1, scenarioId: "s", strict: true, awaitArmed: true },
    });
    expect(runScenario).toHaveBeenCalledWith(CP_ID, 1, "s", {
      strict: true,
      awaitArmed: true,
    });
  });

  it("run_scenario without options calls the port as before", async () => {
    const runScenario = vi.fn().mockResolvedValue(undefined);
    await handleJsonCommand(facadeTarget({ runScenario }), {
      command: "run_scenario",
      params: { connector: 1, scenarioId: "s" },
    });
    expect(runScenario).toHaveBeenCalledWith(CP_ID, 1, "s");
  });

  it("run_scenario_file forwards strict", async () => {
    const runScenarioFile = vi.fn().mockResolvedValue({ scenarioId: "f" });
    await handleJsonCommand(facadeTarget({ runScenarioFile }), {
      command: "run_scenario_file",
      params: { connector: 3, file: "/tmp/s.json", strict: false },
    });
    expect(runScenarioFile).toHaveBeenCalledWith(CP_ID, "/tmp/s.json", {
      connectorId: 3,
      strict: false,
    });
  });

  it("disconnect with stopTransactions stops first, with the reason", async () => {
    const disconnect = vi.fn();
    const stopTransactionsThenClose = vi.fn().mockResolvedValue(undefined);
    await handleJsonCommand(
      facadeTarget({ disconnect, stopTransactionsThenClose }),
      {
        command: "disconnect",
        params: { stopTransactions: true, reason: "PowerLoss" },
      },
    );
    expect(stopTransactionsThenClose).toHaveBeenCalledWith(
      CP_ID,
      "disconnect",
      "PowerLoss",
    );
    expect(disconnect).not.toHaveBeenCalled();
  });

  it("disconnect without stopTransactions only disconnects", async () => {
    const disconnect = vi.fn().mockResolvedValue(undefined);
    const stopTransactionsThenClose = vi.fn();
    await handleJsonCommand(
      facadeTarget({ disconnect, stopTransactionsThenClose }),
      { command: "disconnect", params: {} },
    );
    expect(disconnect).toHaveBeenCalledWith(CP_ID);
    expect(stopTransactionsThenClose).not.toHaveBeenCalled();
  });

  it("disconnect refuses an unknown reason", async () => {
    await expect(
      handleJsonCommand(
        facadeTarget({
          disconnect: vi.fn(),
          stopTransactionsThenClose: vi.fn(),
        }),
        {
          command: "disconnect",
          params: { stopTransactions: true, reason: "x" },
        },
      ),
    ).rejects.toThrow(/reason/);
  });
});
