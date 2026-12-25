import { describe, expect, it } from "vitest";
import {
  DER_CONTROL_TYPES,
  DerControlStore,
  derControlFieldOf,
  type DerSetRequest,
} from "../DerControlStore";

const T0 = Date.UTC(2026, 11, 24, 10, 0, 0);
const iso = (ms: number): string => new Date(ms).toISOString();
const sec = (s: number): number => T0 + s * 1000;

function curve(
  id: string,
  type: string,
  priority: number,
  opts: { start?: number; duration?: number; isDefault?: boolean } = {},
): DerSetRequest {
  return {
    isDefault: opts.isDefault ?? false,
    controlId: id,
    controlType: type,
    curve: {
      priority,
      yUnit: "PctMaxW",
      curveData: [{ x: 100, y: 100 }],
      ...(opts.start !== undefined ? { startTime: iso(opts.start) } : {}),
      ...(opts.duration !== undefined ? { duration: opts.duration } : {}),
    },
  };
}

function store(): DerControlStore {
  return new DerControlStore(DER_CONTROL_TYPES);
}

describe("derControlFieldOf (R04.FR.16)", () => {
  it("maps types to their request field", () => {
    expect(derControlFieldOf("FixedPFAbsorb")).toBe("fixedPFAbsorb");
    expect(derControlFieldOf("FixedPFInject")).toBe("fixedPFInject");
    expect(derControlFieldOf("FixedVar")).toBe("fixedVar");
    expect(derControlFieldOf("LimitMaxDischarge")).toBe("limitMaxDischarge");
    expect(derControlFieldOf("FreqDroop")).toBe("freqDroop");
    expect(derControlFieldOf("EnterService")).toBe("enterService");
    expect(derControlFieldOf("Gradients")).toBe("gradient");
    expect(derControlFieldOf("VoltVar")).toBe("curve");
  });
});

describe("DerControlStore.set", () => {
  it("R04.FR.01 rejects an unsupported type with NotSupported", () => {
    const s = new DerControlStore(["VoltWatt"]);
    expect(s.set(curve("c", "VoltVar", 1, { start: sec(10) }), T0).status).toBe(
      "NotSupported",
    );
  });

  it("R04.FR.17 rejects a mismatching or multiple control field", () => {
    const s = store();
    const wrong = { ...curve("c", "FixedVar", 1, { start: sec(5) }) };
    expect(s.set(wrong, T0).status).toBe("Rejected");
    const two: DerSetRequest = {
      ...curve("c", "VoltWatt", 1, { start: sec(5) }),
      fixedVar: { priority: 1, setpoint: 1, unit: "PctMaxVar" },
    };
    expect(s.set(two, T0).status).toBe("Rejected");
    const none: DerSetRequest = {
      isDefault: false,
      controlId: "c",
      controlType: "VoltWatt",
    };
    expect(s.set(none, T0).status).toBe("Rejected");
  });

  it("R04.FR.13 rejects a default with startTime or duration", () => {
    const s = store();
    expect(
      s.set(curve("d", "VoltWatt", 1, { isDefault: true, start: sec(5) }), T0)
        .status,
    ).toBe("Rejected");
    expect(
      s.set(curve("d", "VoltWatt", 1, { isDefault: true, duration: 5 }), T0)
        .status,
    ).toBe("Rejected");
  });

  it("R04.FR.15 rejects a scheduled EnterService or Gradients", () => {
    const s = store();
    expect(
      s.set(
        {
          isDefault: false,
          controlId: "e",
          controlType: "EnterService",
          enterService: {
            priority: 1,
            highVoltage: 1,
            lowVoltage: 1,
            highFreq: 1,
            lowFreq: 1,
          },
        },
        T0,
      ).status,
    ).toBe("Rejected");
    expect(
      s.set(
        {
          isDefault: false,
          controlId: "g",
          controlType: "Gradients",
          gradient: { priority: 1, gradient: 1, softGradient: 1 },
        },
        T0,
      ).status,
    ).toBe("Rejected");
    expect(
      s.set(
        {
          isDefault: true,
          controlId: "g",
          controlType: "Gradients",
          gradient: { priority: 1, gradient: 1, softGradient: 1 },
        },
        T0,
      ).status,
    ).toBe("Accepted");
  });

  it("R04.FR.02 accepts the first default", () => {
    const s = store();
    expect(s.set(curve("d1", "VoltWatt", 5, { isDefault: true }), T0)).toEqual({
      status: "Accepted",
    });
    expect(s.all()).toHaveLength(1);
  });

  it("R04.FR.03 a new default with a lower priority value supersedes the old one", () => {
    const s = store();
    s.set(curve("d1", "VoltWatt", 5, { isDefault: true }), T0);
    const r = s.set(curve("d2", "VoltWatt", 2, { isDefault: true }), T0);
    expect(r).toEqual({ status: "Accepted", supersededIds: ["d1"] });
    expect(s.all().find((c) => c.controlId === "d1")?.isSuperseded).toBe(true);
    expect(s.active("VoltWatt", T0)?.controlId).toBe("d2");
  });

  it("R04.FR.03 (inference) a new default with a worse priority is stored superseded", () => {
    const s = store();
    s.set(curve("d1", "VoltWatt", 2, { isDefault: true }), T0);
    const r = s.set(curve("d2", "VoltWatt", 2, { isDefault: true }), T0);
    expect(r).toEqual({ status: "Accepted", supersededIds: ["d2"] });
    expect(s.active("VoltWatt", T0)?.controlId).toBe("d1");
  });

  it("R04.FR.04 a default does not affect a scheduled control", () => {
    const s = store();
    s.set(curve("s1", "VoltWatt", 5, { start: sec(0), duration: 100 }), T0);
    const r = s.set(curve("d1", "VoltWatt", 1, { isDefault: true }), T0);
    expect(r).toEqual({ status: "Accepted" });
    expect(s.active("VoltWatt", T0)?.controlId).toBe("s1");
  });

  it("R04.FR.05 accepts a scheduled control when none exists", () => {
    const s = store();
    expect(
      s.set(curve("s1", "VoltWatt", 5, { start: sec(10), duration: 60 }), T0),
    ).toEqual({ status: "Accepted" });
  });

  it("inference: a scheduled control without startTime starts at once", () => {
    const s = store();
    s.set(curve("s1", "VoltWatt", 5, { duration: 60 }), T0);
    expect(s.all()[0]?.startMs).toBe(T0);
    expect(s.active("VoltWatt", T0)?.controlId).toBe("s1");
  });

  it("inference: the same controlId replaces the stored control", () => {
    const s = store();
    s.set(curve("s1", "VoltWatt", 5, { start: sec(10), duration: 60 }), T0);
    s.set(curve("s1", "VoltWatt", 3, { start: sec(10), duration: 60 }), T0);
    expect(s.all()).toHaveLength(1);
    expect(s.all()[0]?.priority).toBe(3);
  });

  it("TC_R_104 / R04.FR.06 supersedes a future control immediately", () => {
    const s = store();
    s.set(
      curve("control1", "VoltWatt", 5, { start: sec(100), duration: 60 }),
      T0,
    );
    const r = s.set(
      curve("control2", "VoltWatt", 2, { start: sec(200), duration: 60 }),
      T0,
    );
    expect(r).toEqual({ status: "Accepted", supersededIds: ["control1"] });
    const got = s.get({}, T0).controls;
    expect(got.find((c) => c.controlId === "control1")?.isSuperseded).toBe(
      true,
    );
    expect(got.find((c) => c.controlId === "control2")?.isSuperseded).toBe(
      false,
    );
  });

  it("TC_R_105 / R04.FR.07 supersedes an active control at the start of the new one", () => {
    const s = store();
    s.set(
      curve("control1", "VoltWatt", 5, { start: sec(10), duration: 1000 }),
      T0,
    );
    expect(s.advance(sec(0), sec(10))).toEqual([
      { controlId: "control1", started: true, atMs: sec(10) },
    ]);
    const r = s.set(
      curve("control2", "VoltWatt", 2, { start: sec(30), duration: 20 }),
      sec(15),
    );
    expect(r).toEqual({ status: "Accepted" });
    expect(s.active("VoltWatt", sec(20))?.controlId).toBe("control1");
    expect(s.advance(sec(15), sec(30))).toEqual([
      {
        controlId: "control2",
        started: true,
        atMs: sec(30),
        supersededIds: ["control1"],
      },
    ]);
    expect(s.active("VoltWatt", sec(31))?.controlId).toBe("control2");
    expect(s.advance(sec(30), sec(50))).toEqual([
      { controlId: "control2", started: false, atMs: sec(50) },
    ]);
    expect(s.all().find((c) => c.controlId === "control2")).toBeUndefined();
  });

  it("R04.FR.07 supersedes at once when the new control starts immediately", () => {
    const s = store();
    s.set(curve("a", "VoltWatt", 5, { start: sec(0), duration: 100 }), T0);
    const r = s.set(
      curve("b", "VoltWatt", 2, { start: sec(5), duration: 100 }),
      sec(6),
    );
    expect(r).toEqual({ status: "Accepted", supersededIds: ["a"] });
  });

  it("TC_R_106 / R04.FR.08 an active control supersedes the new one", () => {
    const s = store();
    s.set(
      curve("control1", "VoltWatt", 2, { start: sec(0), duration: 100 }),
      T0,
    );
    const r = s.set(
      curve("control2", "VoltWatt", 5, { start: sec(50), duration: 100 }),
      sec(10),
    );
    expect(r).toEqual({ status: "Accepted", supersededIds: ["control2"] });
    const got = s.get({}, sec(10)).controls;
    expect(got.find((c) => c.controlId === "control1")?.isSuperseded).toBe(
      false,
    );
    expect(got.find((c) => c.controlId === "control2")?.isSuperseded).toBe(
      true,
    );
    // R04.FR.09 / R04.FR.20: a superseded control never runs or notifies.
    expect(s.advance(sec(10), sec(60))).toEqual([]);
    expect(s.active("VoltWatt", sec(60))?.controlId).toBe("control1");
  });

  it("R04.FR.08 (inference) a not yet started better control supersedes the new one", () => {
    const s = store();
    s.set(curve("a", "VoltWatt", 2, { start: sec(100), duration: 100 }), T0);
    const r = s.set(
      curve("b", "VoltWatt", 5, { start: sec(10), duration: 5 }),
      T0,
    );
    expect(r).toEqual({ status: "Accepted", supersededIds: ["b"] });
  });

  it("R04.FR.10 deletes a control after startTime + duration", () => {
    const s = store();
    s.set(curve("a", "VoltWatt", 5, { start: sec(0), duration: 10 }), T0);
    expect(s.get({}, sec(9)).status).toBe("Accepted");
    expect(s.get({}, sec(10)).status).toBe("NotFound");
    expect(s.all()).toHaveLength(0);
  });

  it("R04.FR.11 active() falls back to the default", () => {
    const s = store();
    s.set(curve("d", "VoltWatt", 9, { isDefault: true }), T0);
    s.set(curve("a", "VoltWatt", 5, { start: sec(10), duration: 10 }), T0);
    expect(s.active("VoltWatt", sec(5))?.controlId).toBe("d");
    expect(s.active("VoltWatt", sec(12))?.controlId).toBe("a");
    expect(s.active("VoltWatt", sec(20))?.controlId).toBe("d");
    expect(s.active("VoltVar", sec(5))).toBeNull();
  });
});

describe("DerControlStore.get", () => {
  function filled(): DerControlStore {
    const s = store();
    s.set(curve("d1", "VoltWatt", 5, { isDefault: true }), T0);
    s.set(curve("s1", "VoltVar", 5, { start: sec(10), duration: 100 }), T0);
    s.set(curve("s2", "VoltWatt", 5, { start: sec(10), duration: 100 }), T0);
    return s;
  }

  it("R04.FR.33 no filter returns everything", () => {
    expect(filled().get({}, T0).controls).toHaveLength(3);
  });

  it("R04.FR.34 filters by controlType (and isDefault)", () => {
    expect(filled().get({ controlType: "VoltWatt" }, T0).controls).toHaveLength(
      2,
    );
    expect(
      filled().get({ controlType: "VoltWatt", isDefault: true }, T0).controls,
    ).toHaveLength(1);
  });

  it("R04.FR.35 filters by controlId and ignores controlType", () => {
    const r = filled().get({ controlId: "s1", controlType: "VoltWatt" }, T0);
    expect(r.controls.map((c) => c.controlId)).toEqual(["s1"]);
  });

  it("R04.FR.37 isDefault only", () => {
    expect(filled().get({ isDefault: false }, T0).controls).toHaveLength(2);
  });

  it("R04.FR.30 NotFound when nothing matches", () => {
    expect(filled().get({ controlId: "zz" }, T0).status).toBe("NotFound");
    expect(filled().get({ controlType: "WattPF" }, T0).status).toBe("NotFound");
  });

  it("R04.FR.36 NotSupported for an unsupported controlType", () => {
    const s = new DerControlStore(["VoltWatt"]);
    expect(s.get({ controlType: "VoltVar" }, T0)).toEqual({
      status: "NotSupported",
      controls: [],
    });
  });
});

describe("DerControlStore.clear", () => {
  function filled(): DerControlStore {
    const s = store();
    s.set(curve("d1", "VoltWatt", 5, { isDefault: true }), T0);
    s.set(curve("s1", "VoltVar", 5, { start: sec(10), duration: 100 }), T0);
    s.set(curve("s2", "VoltWatt", 5, { start: sec(10), duration: 100 }), T0);
    return s;
  }

  it("R04.FR.46 clears one control by id and isDefault", () => {
    const s = filled();
    expect(s.clear({ isDefault: false, controlId: "s1" }, T0).status).toBe(
      "Accepted",
    );
    expect(s.all().map((c) => c.controlId)).toEqual(["d1", "s2"]);
    expect(s.clear({ isDefault: true, controlId: "s2" }, T0).status).toBe(
      "NotFound",
    );
  });

  it("R04.FR.42 NotFound for an unknown id", () => {
    expect(
      filled().clear({ isDefault: false, controlId: "zz" }, T0).status,
    ).toBe("NotFound");
  });

  it("R04.FR.45 clears all of a type for isDefault", () => {
    const s = filled();
    expect(
      s.clear({ isDefault: false, controlType: "VoltWatt" }, T0).status,
    ).toBe("Accepted");
    expect(s.all().map((c) => c.controlId)).toEqual(["d1", "s1"]);
  });

  it("R04.FR.41 NotFound when the type is not set for isDefault", () => {
    expect(
      filled().clear({ isDefault: true, controlType: "VoltVar" }, T0).status,
    ).toBe("NotFound");
  });

  it("R04.FR.44 clears everything of an isDefault, Accepted even when empty", () => {
    const s = filled();
    expect(s.clear({ isDefault: false }, T0).status).toBe("Accepted");
    expect(s.all().map((c) => c.controlId)).toEqual(["d1"]);
    expect(s.clear({ isDefault: false }, T0).status).toBe("Accepted");
  });

  it("R04.FR.43 NotSupported for an unsupported type without controlId", () => {
    const s = new DerControlStore(["VoltWatt"]);
    expect(
      s.clear({ isDefault: true, controlType: "VoltVar" }, T0).status,
    ).toBe("NotSupported");
  });
});
