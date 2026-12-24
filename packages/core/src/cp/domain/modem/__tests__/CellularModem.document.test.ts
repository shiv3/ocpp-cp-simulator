import { describe, expect, it } from "vitest";
import { StationState } from "../../services/StationState";
import type { ModemRepository } from "../../persistence/ModemRepository";
import { CellularModem } from "../CellularModem";

class MemoryRepository implements ModemRepository {
  document: string | null = null;
  load(): string | null {
    return this.document;
  }
  save(document: string): void {
    this.document = document;
  }
  delete(): void {
    this.document = null;
  }
}

describe("CellularModem as a window onto the station document", () => {
  it("keeps its state in the modem slice and no copy of its own", () => {
    const station = new StationState();
    const modem = new CellularModem(
      "cp",
      { sim: { iccid: "8900" } },
      new MemoryRepository(),
      station,
    );
    expect(station.document().modem?.sim?.iccid).toBe("8900");
    modem.suspendSubscription();
    expect(station.document().modem?.sim?.subscription).toBe("suspended");
    expect(modem.sim?.subscription).toBe("suspended");
    modem.removeSim();
    expect(station.document().modem?.sim).toBeNull();
    expect(JSON.parse(JSON.stringify(station.document()))).toEqual(
      station.document(),
    );
  });

  it("leaves a refused change out of the document", () => {
    const station = new StationState();
    const modem = new CellularModem("cp", {}, new MemoryRepository(), station);
    const before = station.document();
    expect(() => modem.removeSim()).toThrow(/empty/);
    expect(station.document()).toBe(before);
  });

  it("survives a restart as today: the stored row wins over the configuration", () => {
    const repository = new MemoryRepository();
    const first = new CellularModem(
      "cp",
      { sim: { iccid: "1" } },
      repository,
      new StationState(),
    );
    first.replaceSim({ iccid: "2" });
    const station = new StationState();
    const again = new CellularModem(
      "cp",
      { sim: { iccid: "1" } },
      repository,
      station,
    );
    expect(again.sim?.iccid).toBe("2");
    expect(again.sim?.simId).toBe("cp-sim-2");
    expect(station.document().modem?.seq).toBe(2);
    expect(JSON.parse(repository.document as string).v).toBe(1);
    expect(
      CellularModem.restore("cp", repository, new StationState())?.sim?.iccid,
    ).toBe("2");
  });
});
