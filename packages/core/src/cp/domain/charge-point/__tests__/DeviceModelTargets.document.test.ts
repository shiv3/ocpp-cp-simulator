import { describe, expect, it } from "vitest";
import { StationState } from "../../services/StationState";
import { DeviceModelTargets } from "../DeviceModelTargets";

describe("DeviceModelTargets as a window onto the station document", () => {
  it("keeps Target, MinSet and MaxSet in the variables slice", () => {
    const station = new StationState();
    const targets = new DeviceModelTargets(station);
    targets.declare("K");
    expect(station.document().variables).toBeUndefined();
    targets.set("K", 5);
    targets.setLimit("K", "MinSet", 1);
    targets.setLimit("K", "MaxSet", 9);
    expect(station.document().variables?.byKey["~K"]).toEqual({
      target: 5,
      minSet: 1,
      maxSet: 9,
    });
    expect(targets.get("K")).toBe(5);
    expect(targets.getLimit("K", "MaxSet")).toBe(9);
    expect(JSON.parse(JSON.stringify(station.document()))).toEqual(
      station.document(),
    );
  });

  it("drops the attributes when the key is undeclared, and tells listeners of a real change only", () => {
    const station = new StationState();
    const targets = new DeviceModelTargets(station);
    const heard: string[] = [];
    targets.onChange((k) => heard.push(k));
    targets.declare("K");
    targets.set("K", 5);
    targets.set("K", 5);
    expect(heard).toEqual(["K"]);
    targets.undeclare("K");
    expect(station.document().variables).toBeUndefined();
    expect(targets.get("K")).toBeUndefined();
  });

  it("is not stored: a new station has no Target", () => {
    const first = new DeviceModelTargets(new StationState());
    first.declare("K");
    first.set("K", 5);
    const second = new DeviceModelTargets(new StationState());
    second.declare("K");
    expect(second.get("K")).toBeUndefined();
  });
});
